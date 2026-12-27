import { adminDb } from "@/lib/server/admin";
import { readJson, requireUser, respond } from "@/lib/server/http";
import { redeemReservation } from "@/lib/server/reservations";

export const POST = (request: Request) =>
  respond(async () => {
    const staffUid = await requireUser(request);
    const { code } = await readJson(request);
    return redeemReservation(adminDb(), { staffUid, id: code });
  });
