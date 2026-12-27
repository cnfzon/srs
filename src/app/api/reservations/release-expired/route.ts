import { adminDb } from "@/lib/server/admin";
import { isCronRequest } from "@/lib/server/cron";
import { requireUser, respond } from "@/lib/server/http";
import { releaseAllExpired, releaseExpired } from "@/lib/server/reservations";

/** 由排程定時呼叫，有人開著相關頁面時也會呼叫。重複呼叫不會重複還庫存 */
export const POST = (request: Request) =>
  respond(async () => {
    if (isCronRequest(request)) return { released: await releaseAllExpired(adminDb()) };
    await requireUser(request);
    return { released: await releaseExpired(adminDb()) };
  });
