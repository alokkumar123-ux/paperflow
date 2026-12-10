import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { apiError, RequestError, requireOrder } from "@/lib/server-access";

export async function POST(request: Request) {
  try {
    const { orderId, confirmed } = await request.json();
    const { ref } = await requireOrder(request, orderId);
    const status = await adminDb.runTransaction(async (tx) => {
      const order = (await tx.get(ref)).data();
      if (order?.status === "ready") return "ready";
      const attempt = order?.printAttempt;
      const uncertain = attempt?.state === "unknown" || (attempt?.state === "active" && attempt.expiresAt <= Date.now());
      if (order?.status !== "printing" && !(order?.status === "queued" && uncertain && confirmed === true)) {
        throw new RequestError(409, "Send the order to the printer and check the pages first.");
      }
      tx.update(ref, { status: "ready", updatedAt: FieldValue.serverTimestamp() });
      return "ready";
    });
    return Response.json({ status });
  } catch (error) { return apiError(error); }
}
