// 在本機 Emulator 建立示範帳號與假資料。只會連 demo-srs，不可能寫到正式專案。
import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getDatabase } from "firebase-admin/database";
import { GeoPoint, getFirestore, Timestamp } from "firebase-admin/firestore";

export const DEMO_PASSWORD = "demo1234";
export const DEMO_ACCOUNTS = [
  { email: "user@demo.local", displayName: "示範使用者", role: "user" },
  { email: "staff@demo.local", displayName: "示範據點人員", role: "staff" },
  { email: "operator@demo.local", displayName: "示範操作員", role: "staff", operator: true },
];
const STATIONS = [
  ["demo-a", "示範據點 A", "假資料，非真實合作據點", 25.0433, 121.5348, 40, 30],
  ["demo-b", "示範據點 B", "假資料，非真實合作據點", 25.0465, 121.539, 12, 8],
  ["demo-c", "示範據點 C", "假資料，非真實合作據點", 25.0405, 121.5305, 0, 0],
];

export async function seed() {
  process.env.FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
  process.env.FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9099";
  process.env.FIREBASE_DATABASE_EMULATOR_HOST = "127.0.0.1:9000";
  const app = initializeApp({ projectId: "demo-srs", databaseURL: "https://demo-srs-default-rtdb.firebaseio.com" }, "seed");
  const [auth, db, rtdb] = [getAuth(app), getFirestore(app), getDatabase(app)];

  for (const { email, displayName, role, operator } of DEMO_ACCOUNTS) {
    const { uid } = await auth
      .getUserByEmail(email)
      .catch(() => auth.createUser({ email, displayName, password: DEMO_PASSWORD }));
    await db.doc(`users/${uid}`).set({ uid, email, displayName, role, createdAt: Timestamp.now() });
    if (operator) await rtdb.ref(`operators/${uid}`).set(true);
  }
  for (const [id, name, description, lat, lng, cups, boxes] of STATIONS) {
    const quantity = cups + boxes;
    await db.doc(`stations/${id}`).set({
      name, description, quantity,
      category: "循環容器據點",
      location: new GeoPoint(lat, lng),
      inventory: [{ name: "循環杯", quantity: cups, unit: "個" }, { name: "循環餐盒", quantity: boxes, unit: "個" }],
      status: quantity > 50 ? "STABLE" : quantity > 0 ? "WARNING" : "CRITICAL",
      updatedAt: Timestamp.now(),
    });
  }
  rtdb.goOffline();
}
