import { adminDb } from "@/lib/server/admin";
import { requireUser, respond } from "@/lib/server/http";
import { releaseExpired } from "@/lib/server/reservations";

/** 有人開著相關頁面時會定期呼叫。重複呼叫不會重複還庫存 */
export const POST = (request: Request) =>
  respond(async () => {
    await requireUser(request);
    return { released: await releaseExpired(adminDb()) };
  });
