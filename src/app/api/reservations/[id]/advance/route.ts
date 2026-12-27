import { adminDb } from "@/lib/server/admin";
import { readJson, requireUser, respond } from "@/lib/server/http";
import { advanceReturn } from "@/lib/server/reservations";

export const POST = (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  respond(async () => {
    const staffUid = await requireUser(request);
    const { to, stationId, items } = await readJson(request);
    return advanceReturn(adminDb(), { staffUid, id: (await params).id, to, stationId, items });
  });
