// 安全規則測試。需要 Emulator：pnpm test:emulator
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, test } from "node:test";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from "firebase/firestore";
import { get, ref, remove, serverTimestamp, set, update } from "firebase/database";

let env;
const file = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const store = (uid) => (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext()).firestore();
const rtdb = (uid) => (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext()).database();
const profile = (uid, role) => ({ uid, email: `${uid}@demo.local`, displayName: uid, role });
const station = { name: "A", inventory: [], quantity: 0, status: "CRITICAL" };
const move = (uid, extra = {}) => ({ id: "c1", action: "MOVE", dist: 15, ts: Date.now(), uid, ...extra });

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-srs-rules",
    firestore: { rules: file("firestore.rules"), host: "127.0.0.1", port: 8080 },
    database: { rules: file("database.rules.json"), host: "127.0.0.1", port: 9000 },
  });
});
after(() => env?.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.clearDatabase();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "users/user"), profile("user", "user"));
    await setDoc(doc(db, "users/staff"), profile("staff", "staff"));
    await setDoc(doc(db, "stations/s1"), station);
    await setDoc(doc(db, "requests/r1"), { uid: "user", status: "PENDING" });
    await set(ref(ctx.database()), {
      operators: { operator: true, revoked: false },
      command_bridge: { cmd: "A", src: "local", robot_state: { estop_latched: false } },
    });
  });
});

describe("誰能控制機器人", () => {
  for (const [who, uid] of [["未登入", null], ["一般使用者", "user"], ["據點人員", "staff"], ["已撤銷的操作員", "revoked"]]) {
    test(`${who}：不能讀狀態、下指令、按急停、交握或連影像`, async () => {
      const db = rtdb(uid);
      await assertFails(get(ref(db, "command_bridge")));
      await assertFails(set(ref(db, "command_bridge/action_cmd"), move(uid ?? "x")));
      await assertFails(set(ref(db, "command_bridge/estop_cmd"), { id: "e", ts: Date.now(), uid: uid ?? "x" }));
      await assertFails(set(ref(db, "command_bridge/operator_heartbeat"), { uid: uid ?? "x", ts: serverTimestamp() }));
      await assertFails(update(ref(db, "command_bridge"), { cmd: "B", src: "web" }));
      await assertFails(set(ref(db, "command_bridge"), { cmd: "B", src: "web" }));
      await assertFails(set(ref(db, "webrtc_signaling/offer"), { type: "offer", sdp: "x" }));
    });
  }
  test("沒有人能從網頁把自己加進操作員名單", async () => {
    for (const uid of ["user", "staff", "operator"]) await assertFails(set(ref(rtdb(uid), `operators/${uid}`), true));
    await assertFails(get(ref(rtdb("user"), "operators")));
    await assertSucceeds(get(ref(rtdb("user"), "operators/user")));
  });
  test("操作員：可以下指令、急停、交握與連影像", async () => {
    const db = rtdb("operator");
    await assertSucceeds(get(ref(db, "command_bridge")));
    await assertSucceeds(set(ref(db, "command_bridge/action_cmd"), move("operator")));
    await assertSucceeds(set(ref(db, "command_bridge/action_cmd"), { id: "c2", action: "WORK", ts: Date.now(), uid: "operator" }));
    await assertSucceeds(set(ref(db, "command_bridge/estop_cmd"), { id: "e", ts: Date.now(), uid: "operator" }));
    await assertSucceeds(update(ref(db, "command_bridge"), { cmd: "B", src: "web" }));
    await assertSucceeds(remove(ref(db, "webrtc_signaling")));
  });
  test("操作員：過期、未來、超出距離、冒名或格式錯誤的指令被擋下", async () => {
    const target = ref(rtdb("operator"), "command_bridge/action_cmd");
    const bad = [
      { ts: Date.now() - 6000 }, { ts: Date.now() + 10_000 }, { dist: 31 }, { dist: -31 }, { dist: null },
      { uid: "someone" }, { action: "RESET" }, { action: "HACK" }, { id: "" }, { extra: 1 },
    ];
    for (const extra of bad) await assertFails(set(target, move("operator", extra)));
    await assertFails(set(target, "Zm9v"));
    await assertFails(remove(target));
  });
  test("操作員：心跳只能用伺服器當下的時間，不能預填未來或冒名", async () => {
    const target = ref(rtdb("operator"), "command_bridge/operator_heartbeat");
    await assertSucceeds(set(target, { uid: "operator", ts: serverTimestamp() }));
    for (const bad of [{ ts: Date.now() + 60_000 }, { ts: 1 }, { uid: "someone" }, { extra: 1 }]) {
      await assertFails(set(target, { uid: "operator", ts: serverTimestamp(), ...bad }));
    }
    await assertFails(remove(target));
  });
  test("操作員：不能偽造機器人的狀態", async () => {
    const db = rtdb("operator");
    await assertFails(set(ref(db, "command_bridge/robot_state"), { estop_latched: true }));
    await assertFails(set(ref(db, "command_bridge/payload"), "x"));
    await assertFails(set(ref(db, "command_bridge"), { cmd: "B", src: "web" }));
  });
});

describe("Firestore 權限", () => {
  test("未登入：什麼都讀不到", async () => {
    for (const path of ["stations/s1", "users/user", "requests/r1"]) await assertFails(getDoc(doc(store(null), path)));
  });
  test("一般使用者：能看據點，不能新增、修改、刪除", async () => {
    const db = store("user");
    await assertSucceeds(getDoc(doc(db, "stations/s1")));
    await assertFails(setDoc(doc(db, "stations/s2"), station));
    await assertFails(updateDoc(doc(db, "stations/s1"), { quantity: 999 }));
    await assertFails(deleteDoc(doc(db, "stations/s1")));
  });
  test("據點人員：能管理據點，但資料要合理", async () => {
    const db = store("staff");
    await assertSucceeds(setDoc(doc(db, "stations/s2"), station));
    await assertFails(setDoc(doc(db, "stations/s3"), { ...station, quantity: -1 }));
    await assertFails(setDoc(doc(db, "stations/s3"), { ...station, status: "???" }));
    await assertSucceeds(deleteDoc(doc(db, "stations/s2")));
  });
  test("不能替自己升級角色", async () => {
    await assertFails(setDoc(doc(store("new"), "users/new"), profile("new", "admin")));
    await assertSucceeds(setDoc(doc(store("new"), "users/new"), profile("new", "user")));
    await assertFails(updateDoc(doc(store("user"), "users/user"), { role: "admin" }));
    await assertSucceeds(updateDoc(doc(store("user"), "users/user"), { displayName: "新名字" }));
    await assertFails(getDoc(doc(store("new"), "users/user")));
  });
  test("預約：只能看自己的，且任何人都不能從網頁直接寫入", async () => {
    await assertSucceeds(getDocs(query(collection(store("user"), "requests"), where("uid", "==", "user"), where("status", "==", "PENDING"))));
    await assertFails(getDoc(doc(store("new"), "requests/r1")));
    await assertSucceeds(getDoc(doc(store("staff"), "requests/r1")));
    for (const uid of ["user", "staff"]) {
      for (const status of ["REDEEMED", "RETURNED", "WASHING", "AVAILABLE"]) {
        await assertFails(updateDoc(doc(store(uid), "requests/r1"), { status }));
      }
      await assertFails(setDoc(doc(store(uid), "requests/r2"), { uid, status: "PENDING" }));
    }
  });
});
