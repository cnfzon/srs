// 定時工作的身分驗證。不依賴其他套件，方便測試。
import { createHash, timingSafeEqual } from "node:crypto";

const digest = (text: string) => createHash("sha256").update(text).digest();

/** 排程帶著正確的 CRON_SECRET 才算數。沒有設定密鑰，或密鑰太短時一律拒絕 */
export function isCronRequest(request: Request, secret = process.env.CRON_SECRET): boolean {
  if (!secret || secret.length < 16) return false;
  return timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`));
}
