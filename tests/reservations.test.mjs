// 預約、過期、核銷的邏輯測試。需要 Emulator：pnpm test:emulator
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import {
  cancelReservation, createReservation, redeemReservation, releaseExpired,
} from "../src/lib/server/reservations.ts";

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
