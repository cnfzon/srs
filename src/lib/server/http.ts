import { NextResponse } from "next/server";
import { adminAuth, adminDb } from "./admin";
import { ReservationError } from "./reservations";

/** 驗證登入者。回傳 uid，沒有有效登入就丟出 401 */
export async function requireUser(request: Request): Promise<string> {
  const token = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
  if (!token) throw new ReservationError(401, "請先登入");
  // 先初始化，設定錯誤才不會被誤報成登入失效
  const auth = adminAuth();
  try {
    return (await auth.verifyIdToken(token)).uid;
  } catch {
    throw new ReservationError(401, "登入已失效，請重新登入");
  }
}

export async function requireStaff(request: Request): Promise<string> {
  const uid = await requireUser(request);
  const profile = await adminDb().collection("users").doc(uid).get();
  if (!["staff", "admin"].includes(profile.get("role"))) {
    throw new ReservationError(403, "只有據點人員可以核銷");
  }
  return uid;
}

/** 統一的錯誤處理：預期內的錯誤回傳原因，其他只記在伺服器端 */
export async function respond(work: () => Promise<unknown>): Promise<NextResponse> {
  try {
    return NextResponse.json((await work()) ?? { ok: true });
  } catch (error) {
    if (error instanceof ReservationError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("API 發生未預期的錯誤:", error);
    return NextResponse.json({ error: "系統異常，請稍後再試" }, { status: 500 });
  }
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") throw new ReservationError(400, "請求格式不正確");
  return body;
}
