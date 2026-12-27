// 伺服器端的 Firebase Admin。只能被 API route 匯入。
import { cert, getApps, initializeApp } from "firebase-admin/app";
import type { App } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { DEMO_PROJECT_ID, USE_EMULATORS } from "../demo";

function createApp(): App {
  if (USE_EMULATORS) {
    // 示範模式固定用 demo- 專案，不可能碰到正式資料
    process.env.FIRESTORE_EMULATOR_HOST ??= "127.0.0.1:8080";
    process.env.FIREBASE_AUTH_EMULATOR_HOST ??= "127.0.0.1:9099";
    return initializeApp({ projectId: DEMO_PROJECT_ID });
  }
  const json = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!json) throw new Error("缺少環境變數 FIREBASE_SERVICE_ACCOUNT_JSON，請參考 .env.example");
  return initializeApp({ credential: cert(JSON.parse(json)) });
}

const adminApp = () => getApps()[0] ?? createApp();
export const adminAuth = () => getAuth(adminApp());
export const adminDb = () => getFirestore(adminApp());
