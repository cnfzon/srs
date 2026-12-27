// 預約、過期、核銷的邏輯測試。需要 Emulator：pnpm test:emulator
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import {
  advanceReturn, cancelReservation, createReservation, redeemReservation, releaseAllExpired, releaseExpired,
} from "../src/lib/server/reservations.ts";
import { isCronRequest } from "../src/lib/server/cron.ts";

process.env.FIRESTORE_EMULATOR_HOST ??= "127.0.0.1:8080";
const PROJECT = "demo-srs-reservations";
const db = getFirestore(initializeApp({ projectId: PROJECT }));
const T0 = new Date("2026-01-01T00:00:00Z");
const minutes = (n) => new Date(T0.getTime() + n * 60_000);
const cups = (quantity) => [{ name: "循環杯", quantity }];
const stock = async (id = "s1") => {
  const snapshot = await db.doc(`stations/${id}`).get();
  return { cups: snapshot.get("inventory")[0].quantity, total: snapshot.get("quantity"), status: snapshot.get("status") };
};
const status = async (id) => (await db.doc(`requests/${id}`).get()).get("status");
const fails = (promise, code, pattern) =>
  assert.rejects(promise, (e) => { assert.equal(e.status, code, e.message); assert.match(e.message, pattern); return true; });

beforeEach(async () => {
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });
  await db.doc("users/staff").set({ role: "staff" });
  await db.doc("users/u1").set({ role: "user" });
  await db.doc("stations/s2").set({
    name: "另一個據點", quantity: 1, status: "WARNING", inventory: [{ name: "循環杯", quantity: 1, unit: "個" }],
  });
  await db.doc("stations/s1").set({
    name: "示範據點", quantity: 55, status: "STABLE",
    inventory: [{ name: "循環杯", quantity: 5, unit: "個" }, { name: "循環餐盒", quantity: 50, unit: "個" }],
  });
});

test("預約會扣庫存，並更新總數與狀態", async () => {
  const { id } = await createReservation(db, { uid: "u1", stationId: "s1", items: cups(5), now: T0 });
  assert.deepEqual(await stock(), { cups: 0, total: 50, status: "WARNING" });
  assert.equal(await status(id), "PENDING");
});

test("庫存不足時整筆失敗，不會只扣一部分", async () => {
  const items = [{ name: "循環餐盒", quantity: 3 }, { name: "循環杯", quantity: 6 }];
  await fails(createReservation(db, { uid: "u1", stationId: "s1", items, now: T0 }), 409, /循環杯.*不足/);
  assert.deepEqual(await stock(), { cups: 5, total: 55, status: "STABLE" });
});

test("12 人同時搶 5 個杯子，剛好 5 人成功", async () => {
  const results = await Promise.allSettled(
    Array.from({ length: 12 }, (_, i) => createReservation(db, { uid: `u${i}`, stationId: "s1", items: cups(1), now: T0 }))
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 5);
  assert.equal((await stock()).cups, 0);
});

test("同一人不能同時有兩筆有效預約，連點也一樣", async () => {
  const attempt = () => createReservation(db, { uid: "u1", stationId: "s1", items: cups(1), now: T0 });
  const results = await Promise.allSettled([attempt(), attempt(), attempt()]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal((await stock()).cups, 4);
});

test("過期釋放：30 分鐘前不還，之後還一次且只還一次", async () => {
  const { id } = await createReservation(db, { uid: "u1", stationId: "s1", items: cups(2), now: T0 });
  assert.equal(await releaseExpired(db, minutes(29)), 0);
  assert.equal((await stock()).cups, 3);
  await Promise.all([releaseExpired(db, minutes(30)), releaseExpired(db, minutes(30)), releaseExpired(db, minutes(30))]);
  assert.deepEqual(await stock(), { cups: 5, total: 55, status: "STABLE" });
  assert.equal(await status(id), "EXPIRED");
});

test("定時釋放：一次清完超過單批數量的過期預約，未到期的不動", async () => {
  const batch = db.batch();
  const add = (id, quantity, holdUntil) =>
    batch.set(db.doc(`requests/${id}`), {
      uid: id, stationId: id.startsWith("late") ? "s1" : "s2", status: "PENDING", holdUntil,
      items: [{ name: "循環杯", quantity, unit: "個" }],
    });
  for (let i = 0; i < 53; i++) add(`late${i}`, 1, T0);
  add("active", 1, minutes(60));
  await batch.commit();
  assert.equal(await releaseAllExpired(db, minutes(31)), 53);
  assert.equal((await stock()).cups, 58);
  assert.equal(await status("active"), "PENDING");
  assert.equal(await releaseAllExpired(db, minutes(31)), 0);
});

test("定時釋放只接受正確的密鑰，沒設定密鑰時一律拒絕", () => {
  const secret = "test-secret-0123456789";
  const call = (authorization) => new Request("http://x", { headers: authorization ? { authorization } : {} });
  assert.equal(isCronRequest(call(`Bearer ${secret}`), secret), true);
  for (const bad of [undefined, "Bearer ", "Bearer wrong", secret, `Bearer ${secret}x`]) {
    assert.equal(isCronRequest(call(bad), secret), false, bad);
  }
  assert.equal(isCronRequest(call("Bearer undefined"), undefined), false);
  assert.equal(isCronRequest(call("Bearer "), ""), false);
  assert.equal(isCronRequest(call("Bearer short"), "short"), false);
});

test("過期的預約會讓位給下一個人", async () => {
  await createReservation(db, { uid: "u1", stationId: "s1", items: cups(5), now: T0 });
  await fails(createReservation(db, { uid: "u2", stationId: "s1", items: cups(1), now: minutes(10) }), 409, /不足/);
  await createReservation(db, { uid: "u2", stationId: "s1", items: cups(1), now: minutes(31) });
  assert.equal((await stock()).cups, 4);
});

test("核銷一次成功，第二次被拒，且庫存不會再變動", async () => {
  const { id } = await createReservation(db, { uid: "u1", stationId: "s1", items: cups(2), now: T0 });
  const result = await redeemReservation(db, { staffUid: "staff", id, now: minutes(5) });
  assert.deepEqual(result.items, [{ name: "循環杯", quantity: 2, unit: "個" }]);
  await fails(redeemReservation(db, { staffUid: "staff", id, now: minutes(6) }), 409, /已經核銷/);
  assert.equal(await releaseExpired(db, minutes(60)), 0);
  assert.equal((await stock()).cups, 3);
});

test("一般使用者與沒有資料的帳號不能核銷", async () => {
  const { id } = await createReservation(db, { uid: "u1", stationId: "s1", items: cups(2), now: T0 });
  for (const staffUid of ["u1", "nobody"]) {
    await fails(redeemReservation(db, { staffUid, id, now: minutes(5) }), 403, /據點人員/);
  }
  assert.equal(await status(id), "PENDING");
});

test("過期後才核銷：拒絕，並歸還庫存", async () => {
  const { id } = await createReservation(db, { uid: "u1", stationId: "s1", items: cups(2), now: T0 });
  await fails(redeemReservation(db, { staffUid: "staff", id, now: minutes(31) }), 409, /過期/);
  assert.equal(await status(id), "EXPIRED");
  assert.equal((await stock()).cups, 5);
});

test("取消會歸還庫存；別人不能取消，也不能重複取消", async () => {
  const { id } = await createReservation(db, { uid: "u1", stationId: "s1", items: cups(2), now: T0 });
  await fails(cancelReservation(db, { uid: "u2", id }), 404, /找不到/);
  await cancelReservation(db, { uid: "u1", id });
  await fails(cancelReservation(db, { uid: "u1", id }), 409, /已經結束/);
  assert.equal((await stock()).cups, 5);
});

test("舊版沒扣過庫存的預約不會被誤還，也不能核銷", async () => {
  await db.doc("requests/legacy").set({ status: "PENDING", stationId: "s1", items: cups(3), expireAt: T0 });
  assert.equal(await releaseExpired(db, minutes(60)), 0);
  await fails(redeemReservation(db, { staffUid: "staff", id: "legacy", now: T0 }), 409, /無法核銷/);
  assert.equal((await stock()).cups, 5);
});

test("據點或品項被刪除時，過期釋放仍能完成", async () => {
  const a = await createReservation(db, { uid: "u1", stationId: "s1", items: cups(2), now: T0 });
  await db.doc("stations/s1").update({ inventory: [], quantity: 0 });
  await releaseExpired(db, minutes(31));
  assert.equal((await stock()).cups, 2);
  const b = await createReservation(db, { uid: "u1", stationId: "s1", items: cups(1), now: minutes(32) });
  await db.doc("stations/s1").delete();
  assert.equal(await releaseExpired(db, minutes(90)), 1);
  assert.deepEqual([await status(a.id), await status(b.id)], ["EXPIRED", "EXPIRED"]);
});

test("不合理的輸入一律拒絕", async () => {
  const attempt = (items, stationId = "s1") => createReservation(db, { uid: "u1", stationId, items, now: T0 });
  for (const items of [null, [], cups(0), cups(-3), cups(1.5), cups("2"), cups(11), [...cups(1), ...cups(1)], [{ quantity: 1 }]]) {
    await assert.rejects(attempt(items), (e) => e.status === 400);
  }
  await fails(attempt(cups(1), "nope"), 404, /據點/);
  await fails(attempt(cups(1), "../users/u1"), 404, /據點/);
  await fails(redeemReservation(db, { staffUid: "staff", id: "a/b", now: T0 }), 404, /代碼/);
  assert.equal((await stock()).cups, 5);
});

// ---- 歸還流程：已領取 → 已歸還 → 清洗中 → 可再使用 ----
const borrow = async (quantity) => {
  const { id } = await createReservation(db, { uid: "u1", stationId: "s1", items: cups(quantity), now: T0 });
  await redeemReservation(db, { staffUid: "staff", id, now: minutes(1) });
  return id;
};
const advance = (id, to, extra = {}) => advanceReturn(db, { staffUid: "staff", id, to, ...extra });

test("歸還流程：只有變成可再使用時才加回庫存，並更新總數與狀態", async () => {
  const id = await borrow(5);
  assert.deepEqual(await stock(), { cups: 0, total: 50, status: "WARNING" });
  for (const to of ["RETURNED", "WASHING"]) {
    await advance(id, to);
    assert.equal(await status(id), to);
    assert.equal((await stock()).cups, 0, `${to} 還不能借，不能算進庫存`);
  }
  await advance(id, "AVAILABLE");
  assert.deepEqual(await stock(), { cups: 5, total: 55, status: "STABLE" });
  const record = await db.doc(`requests/${id}`).get();
  for (const step of ["returned", "washing", "available"]) {
    assert.equal(record.get(`${step}By`), "staff");
    assert.ok(record.get(`${step}At`));
  }
});

test("只有據點人員能改狀態", async () => {
  const id = await borrow(2);
  for (const to of ["RETURNED", "WASHING", "AVAILABLE"]) {
    for (const staffUid of ["u1", "nobody"]) await fails(advance(id, to, { staffUid }), 403, /據點人員/);
    await advance(id, to);
  }
  assert.equal((await stock()).cups, 5);
});

test("不能跳過、倒退或重複，還沒領取的也不能歸還", async () => {
  const pending = await createReservation(db, { uid: "u2", stationId: "s1", items: cups(1), now: T0 });
  await fails(advance(pending.id, "RETURNED"), 409, /尚未領取/);
  const id = await borrow(2);
  await fails(advance(id, "WASHING"), 409, /已領取.*清洗中/);
  await fails(advance(id, "AVAILABLE"), 409, /已領取/);
  await advance(id, "RETURNED");
  await fails(advance(id, "RETURNED"), 409, /已歸還/);
  await advance(id, "WASHING");
  await fails(advance(id, "RETURNED"), 409, /清洗中/);
  await advance(id, "AVAILABLE");
  await fails(advance(id, "AVAILABLE"), 409, /可再使用/);
  await fails(redeemReservation(db, { staffUid: "staff", id, now: minutes(2) }), 409, /已經核銷/);
  await fails(cancelReservation(db, { uid: "u1", id }), 409, /已經結束/);
  assert.equal((await stock()).cups, 4);
});

test("5 人同時按清洗完成，庫存只加一次", async () => {
  const id = await borrow(3);
  await advance(id, "RETURNED");
  await advance(id, "WASHING");
  const results = await Promise.allSettled(Array.from({ length: 5 }, () => advance(id, "AVAILABLE")));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal((await stock()).cups, 5);
});

test("少還時只加回實際歸還的數量，並記下短少", async () => {
  const id = await borrow(3);
  await advance(id, "RETURNED", { items: cups(2) });
  await advance(id, "WASHING");
  await advance(id, "AVAILABLE");
  assert.equal((await stock()).cups, 4);
  assert.deepEqual((await db.doc(`requests/${id}`).get()).get("missingItems"), [{ name: "循環杯", quantity: 1, unit: "個" }]);
});

test("在別的據點歸還，庫存加到歸還的據點", async () => {
  const id = await borrow(2);
  await advance(id, "RETURNED", { stationId: "s2" });
  await advance(id, "WASHING");
  await advance(id, "AVAILABLE");
  assert.equal((await stock("s1")).cups, 3);
  assert.equal((await stock("s2")).cups, 3);
});

test("歸還的據點被刪除時擋下，改選據點後可以完成", async () => {
  const id = await borrow(2);
  await advance(id, "RETURNED");
  await advance(id, "WASHING");
  await db.doc("stations/s1").delete();
  await fails(advance(id, "AVAILABLE"), 404, /重新選擇/);
  assert.equal(await status(id), "WASHING");
  await advance(id, "AVAILABLE", { stationId: "s2" });
  assert.equal((await stock("s2")).cups, 3);
});

test("歸還的內容不合理一律拒絕", async () => {
  const id = await borrow(2);
  for (const items of [cups(3), cups(0), cups(-1), cups(1.5), cups("2"), [], null, [...cups(1), ...cups(1)], [{ name: "別的", quantity: 1 }], [null]]) {
    await fails(advance(id, "RETURNED", { items }), 400, /歸還/);
  }
  for (const to of ["REDEEMED", "PENDING", "constructor", "", null, undefined]) await fails(advance(id, to), 400, /狀態/);
  await fails(advance(id, "RETURNED", { stationId: "../users/u1" }), 404, /據點/);
  await fails(advance("nope", "RETURNED"), 404, /找不到/);
  assert.equal(await status(id), "REDEEMED");
});
