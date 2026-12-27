// 預約、取消、核銷、過期釋放。全部在伺服器端用 transaction 執行。
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import type { DocumentReference, DocumentSnapshot, Firestore, Transaction } from "firebase-admin/firestore";
import { addStock, HOLD_MINUTES, MAX_PER_ITEM, removeStock, summarize } from "../stock.ts";
import type { StockItem } from "../stock.ts";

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

/** 仍占用庫存的預約才有 holdUntil。舊版資料沒扣過庫存，也就沒有這個欄位，不會被誤還 */
function isHolding(request: DocumentSnapshot): boolean {
  return request.get("status") === "PENDING" && request.get("holdUntil") instanceof Timestamp;
}

/** 結束一筆未領取的預約並歸還庫存 */
async function giveBack(tx: Transaction, db: Firestore, request: DocumentSnapshot, status: "EXPIRED" | "CANCELLED") {
  const stationRef = db.collection("stations").doc(request.get("stationId"));
  const station = await tx.get(stationRef);
  if (station.exists) {
    const inventory = addStock(station.get("inventory") ?? [], request.get("items") as StockItem[]);
    tx.update(stationRef, { inventory, ...summarize(inventory), updatedAt: FieldValue.serverTimestamp() });
  }
  tx.update(request.ref, { status, holdUntil: FieldValue.delete(), closedAt: FieldValue.serverTimestamp() });
}

export async function releaseExpired(db: Firestore, now = new Date()): Promise<number> {
  const due = await db.collection("requests").where("holdUntil", "<=", Timestamp.fromDate(now)).limit(50).get();
  const released = await Promise.all(
    due.docs.map(({ ref }) =>
      db.runTransaction(async (tx) => {
        const request = await tx.get(ref);
        if (!isHolding(request)) return false; // 已被其他人處理
        await giveBack(tx, db, request, "EXPIRED");
        return true;
      })
    )
  );
  return released.filter(Boolean).length;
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
    await giveBack(tx, db, request, "CANCELLED");
  });
}

const CLOSED_REASON: Record<string, string> = {
  REDEEMED: "這筆預約已經核銷過",
  EXPIRED: "這筆預約已過期，庫存已釋放",
  CANCELLED: "這筆預約已取消",
};

export async function redeemReservation(
  db: Firestore,
  input: { staffUid: string; id: unknown; now?: Date }
): Promise<{ stationName: string; items: StockItem[] }> {
  const now = input.now ?? new Date();
  const ref = docRef(db, "requests", input.id, "找不到這筆預約，請確認代碼");
  const redeemed = await db.runTransaction(async (tx) => {
    const request = await tx.get(ref);
    if (!request.exists) throw new ReservationError(404, "找不到這筆預約，請確認代碼");
    if (!isHolding(request)) {
      throw new ReservationError(409, CLOSED_REASON[request.get("status")] ?? "這筆預約無法核銷");
    }
    if ((request.get("holdUntil") as Timestamp).toMillis() <= now.getTime()) {
      await giveBack(tx, db, request, "EXPIRED");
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
