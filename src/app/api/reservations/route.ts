import { adminDb } from "@/lib/server/admin";
import { readJson, requireUser, respond } from "@/lib/server/http";
import { createReservation } from "@/lib/server/reservations";

export const POST = (request: Request) =>
  respond(async () => {
    const uid = await requireUser(request);
    const { stationId, items } = await readJson(request);
    return createReservation(adminDb(), { uid, stationId, items });
  });
