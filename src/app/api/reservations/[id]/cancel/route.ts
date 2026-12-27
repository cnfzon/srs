import { adminDb } from "@/lib/server/admin";
import { requireUser, respond } from "@/lib/server/http";
import { cancelReservation } from "@/lib/server/reservations";

export const POST = (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  respond(async () => {
    const uid = await requireUser(request);
    return cancelReservation(adminDb(), { uid, id: (await params).id });
  });
