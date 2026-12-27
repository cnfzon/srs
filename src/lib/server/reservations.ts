// 預約、取消、核銷、歸還、過期釋放。全部在伺服器端用 transaction 執行。
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import type { DocumentReference, DocumentSnapshot, Firestore, Transaction } from "firebase-admin/firestore";
import { addStock, HOLD_MINUTES, MAX_PER_ITEM, removeStock, summarize } from "../stock.ts";
import type { StockItem } from "../stock.ts";
import { LOAN_LABEL, PREVIOUS_STATUS } from "../returns.ts";
import type { LoanStatus } from "../returns.ts";

export class ReservationError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type WantedItem = { name: string; quantity: number };

function parseItems(raw: unknown): WantedItem[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 20) {
    throw new ReservationError(400, "請至少預約一項循環容器");
  }
  const items = raw.map((entry) => {
    const { name, quantity } = (entry ?? {}) as Partial<WantedItem>;
    if (typeof name !== "string" || !name || typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1) {
      throw new ReservationError(400, "預約內容格式不正確");
    }
    if (quantity > MAX_PER_ITEM) throw new ReservationError(400, `每個品項最多預約 ${MAX_PER_ITEM} 個`);
    return { name, quantity };
  });
  if (new Set(items.map((item) => item.name)).size !== items.length) {
    throw new ReservationError(400, "同一品項不能重複列出");
  }
  return items;
}

function docRef(db: Firestore, collection: "requests" | "stations", id: unknown, notFound: string): DocumentReference {
  // 限制字元，避免輸入內含斜線而指到其他路徑
  if (typeof id !== "string" || !/^[\w-]{1,64}$/.test(id)) throw new ReservationError(404, notFound);
  return db.collection(collection).doc(id);
}

/** 權限檢查和動作放在一起，新增 API 時不會漏掉 */
async function assertStaff(db: Firestore, uid: string) {
  const profile = await db.collection("users").doc(uid).get();
  if (!["staff", "admin"].includes(profile.get("role"))) {
    throw new ReservationError(403, "只有據點人員可以執行這個動作");
  }
}

/** 仍占用庫存的預約才有 holdUntil。舊版資料沒扣過庫存，也就沒有這個欄位，不會被誤還 */
function isHolding(request: DocumentSnapshot): boolean {
  return request.get("status") === "PENDING" && request.get("holdUntil") instanceof Timestamp;
}

/** 結束未領取的預約並歸還庫存。這些預約必須屬於同一個據點 */
async function giveBack(tx: Transaction, db: Firestore, requests: DocumentSnapshot[], status: "EXPIRED" | "CANCELLED") {
  const stationRef = db.collection("stations").doc(requests[0].get("stationId"));
  const station = await tx.get(stationRef);
  if (station.exists) {
    const inventory = requests.reduce(
      (stock, request) => addStock(stock, request.get("items") as StockItem[]),
      (station.get("inventory") ?? []) as StockItem[]
    );
    tx.update(stationRef, { inventory, ...summarize(inventory), updatedAt: FieldValue.serverTimestamp() });
  }
  for (const { ref } of requests) {
    tx.update(ref, { status, holdUntil: FieldValue.delete(), closedAt: FieldValue.serverTimestamp() });
  }
}

const RELEASE_BATCH = 50;

/** 釋放過期的預約。同一個據點合併成一個 transaction，避免互相搶鎖 */
export async function releaseExpired(db: Firestore, now = new Date()): Promise<number> {
  const due = await db.collection("requests").where("holdUntil", "<=", Timestamp.fromDate(now)).limit(RELEASE_BATCH).get();
  const byStation = new Map<string, DocumentReference[]>();
  for (const request of due.docs) {
    const stationId = request.get("stationId");
    byStation.set(stationId, [...(byStation.get(stationId) ?? []), request.ref]);
  }
  const results = await Promise.allSettled(
    [...byStation.values()].map((refs) =>
      db.runTransaction(async (tx) => {
        const holding = (await tx.getAll(...refs)).filter(isHolding); // 其他的已被處理
        if (holding.length > 0) await giveBack(tx, db, holding, "EXPIRED");
        return holding.length;
      })
    )
  );
  let released = 0;
  for (const result of results) {
    if (result.status === "fulfilled") released += result.value;
    else console.error("釋放過期預約失敗，下次會再試:", result.reason); // 不能因此擋住新的預約
  }
  return released;
}

/** 給排程用：一次清完所有過期的預約，不受單批數量限制 */
export async function releaseAllExpired(db: Firestore, now = new Date()): Promise<number> {
  let total = 0;
  for (;;) {
    const released = await releaseExpired(db, now);
    total += released;
    if (released < RELEASE_BATCH) return total;
  }
}

export async function createReservation(
  db: Firestore,
  input: { uid: string; stationId: unknown; items: unknown; now?: Date }
): Promise<{ id: string; expireAt: string }> {
  const now = input.now ?? new Date();
  const wanted = parseItems(input.items);
  const stationRef = docRef(db, "stations", input.stationId, "找不到這個據點");
  await releaseExpired(db, now);

  const requestRef = db.collection("requests").doc();
  const expireAt = Timestamp.fromMillis(now.getTime() + HOLD_MINUTES * 60_000);
  await db.runTransaction(async (tx) => {
    const mine = await tx.get(
      db.collection("requests").where("uid", "==", input.uid).where("status", "==", "PENDING")
    );
    if (mine.docs.some(isHolding)) throw new ReservationError(409, "你已有一筆有效預約，請先領取或取消");

    const station = await tx.get(stationRef);
    if (!station.exists) throw new ReservationError(404, "找不到這個據點");
    const result = removeStock(station.get("inventory") ?? [], wanted);
    if (!result.ok) throw new ReservationError(409, `「${result.shortOf}」庫存不足，請重新選擇`);

    tx.update(stationRef, {
      inventory: result.inventory,
      ...summarize(result.inventory),
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.create(requestRef, {
      uid: input.uid,
      stationId: stationRef.id,
      stationName: station.get("name") ?? "",
      items: result.taken,
      status: "PENDING",
      type: "RESERVATION",
      createdAt: FieldValue.serverTimestamp(),
      expireAt,
      holdUntil: expireAt,
    });
  });
  return { id: requestRef.id, expireAt: expireAt.toDate().toISOString() };
}

export async function cancelReservation(db: Firestore, input: { uid: string; id: unknown }): Promise<void> {
  const ref = docRef(db, "requests", input.id, "找不到這筆預約");
  await db.runTransaction(async (tx) => {
    const request = await tx.get(ref);
    if (!request.exists || request.get("uid") !== input.uid) throw new ReservationError(404, "找不到這筆預約");
    if (!isHolding(request)) throw new ReservationError(409, "這筆預約已經結束");
    await giveBack(tx, db, [request], "CANCELLED");
  });
}

const CLOSED_REASON: Record<string, string> = {
  REDEEMED: "這筆預約已經核銷過",
  RETURNED: "這筆預約已經核銷過",
  WASHING: "這筆預約已經核銷過",
  AVAILABLE: "這筆預約已經核銷過",
  EXPIRED: "這筆預約已過期，庫存已釋放",
  CANCELLED: "這筆預約已取消",
};

export async function redeemReservation(
  db: Firestore,
  input: { staffUid: string; id: unknown; now?: Date }
): Promise<{ stationName: string; items: StockItem[] }> {
  await assertStaff(db, input.staffUid);
  const now = input.now ?? new Date();
  const ref = docRef(db, "requests", input.id, "找不到這筆預約，請確認代碼");
  const redeemed = await db.runTransaction(async (tx) => {
    const request = await tx.get(ref);
    if (!request.exists) throw new ReservationError(404, "找不到這筆預約，請確認代碼");
    if (!isHolding(request)) {
      throw new ReservationError(409, CLOSED_REASON[request.get("status")] ?? "這筆預約無法核銷");
    }
    if ((request.get("holdUntil") as Timestamp).toMillis() <= now.getTime()) {
      await giveBack(tx, db, [request], "EXPIRED");
      return null; // 要先讓歸還庫存寫入，再回報過期
    }
    tx.update(ref, {
      status: "REDEEMED",
      holdUntil: FieldValue.delete(),
      redeemedAt: FieldValue.serverTimestamp(),
      redeemedBy: input.staffUid,
    });
    return { stationName: request.get("stationName") as string, items: request.get("items") as StockItem[] };
  });
  if (!redeemed) throw new ReservationError(409, CLOSED_REASON.EXPIRED);
  return redeemed;
}

/** 核對實際歸還的數量。沒有指定就是全數歸還，少還的部分另外記錄 */
function splitReturned(raw: unknown, taken: StockItem[]): { returned: StockItem[]; missing: StockItem[] } {
  if (raw === undefined) return { returned: taken, missing: [] };
  const entries = Array.isArray(raw) ? raw.map((entry) => (entry ?? {}) as Partial<WantedItem>) : [];
  const counts = new Map(entries.map(({ name, quantity }) => [name, quantity]));
  const valid =
    counts.size === entries.length &&
    entries.every(({ name, quantity }) => {
      const limit = taken.find((item) => item.name === name)?.quantity;
      return limit !== undefined && Number.isInteger(quantity) && quantity! >= 0 && quantity! <= limit;
    });
  if (!valid) throw new ReservationError(400, "歸還數量不正確，不能超過領取的數量");
  const returned = taken.map((item) => ({ ...item, quantity: counts.get(item.name) ?? 0 }));
  if (returned.every((item) => item.quantity === 0)) throw new ReservationError(400, "請至少歸還一個容器");
  const missing = taken.map((item, i) => ({ ...item, quantity: item.quantity - returned[i].quantity }));
  const present = (item: StockItem) => item.quantity > 0;
  return { returned: returned.filter(present), missing: missing.filter(present) };
}

/** 把一筆已領取的容器推進到下一個狀態。只有變成「可再使用」時才加回庫存 */
export async function advanceReturn(
  db: Firestore,
  input: { staffUid: string; id: unknown; to: unknown; stationId?: unknown; items?: unknown }
): Promise<void> {
  await assertStaff(db, input.staffUid);
  if (typeof input.to !== "string" || !Object.hasOwn(PREVIOUS_STATUS, input.to)) {
    throw new ReservationError(400, "狀態不正確");
  }
  const to = input.to as keyof typeof PREVIOUS_STATUS;
  const ref = docRef(db, "requests", input.id, "找不到這筆紀錄");
  await db.runTransaction(async (tx) => {
    const request = await tx.get(ref);
    if (!request.exists) throw new ReservationError(404, "找不到這筆紀錄");
    const current = request.get("status") as LoanStatus;
    if (current !== PREVIOUS_STATUS[to]) {
      throw new ReservationError(409, `這筆目前是「${LOAN_LABEL[current] ?? "尚未領取或已結束"}」，不能改成「${LOAN_LABEL[to]}」`);
    }
    const stamp = to.toLowerCase();
    const change: Record<string, unknown> = {
      status: to,
      [`${stamp}At`]: FieldValue.serverTimestamp(),
      [`${stamp}By`]: input.staffUid,
    };
    if (to !== "WASHING") {
      // 歸還的據點可以和領取的不同；據點中途被刪除時也能改選
      const stationId = input.stationId ?? request.get("returnStationId") ?? request.get("stationId");
      const stationRef = docRef(db, "stations", stationId, "找不到歸還的據點，請重新選擇");
      const station = await tx.get(stationRef);
      if (!station.exists) throw new ReservationError(404, "找不到歸還的據點，請重新選擇");
      change.returnStationId = station.id;
      change.returnStationName = station.get("name") ?? "";
      if (to === "RETURNED") {
        const { returned, missing } = splitReturned(input.items, request.get("items"));
        change.returnedItems = returned;
        change.missingItems = missing;
      } else {
        const inventory = addStock(station.get("inventory") ?? [], request.get("returnedItems"));
        tx.update(stationRef, { inventory, ...summarize(inventory), updatedAt: FieldValue.serverTimestamp() });
      }
    }
    tx.update(ref, change);
  });
}
