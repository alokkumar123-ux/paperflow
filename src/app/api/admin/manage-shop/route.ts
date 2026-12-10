import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { collections } from "@/lib/collections";
import { apiError, documentId, RequestError, requireAdmin } from "@/lib/server-access";

export async function POST(request: Request) {
  try {
    await requireAdmin(request);
    const { shopId, action } = await request.json();
    const id = documentId(shopId);
    const ref = adminDb.collection(collections.shops).doc(id);
    await adminDb.runTransaction(async (tx) => {
      if (!(await tx.get(ref)).exists) throw new RequestError(404, "Shop not found.");
      if (action === "delete") {
        const orders = await tx.get(adminDb.collection(collections.orders).where("shopId", "==", id).limit(1));
        if (!orders.empty) throw new RequestError(409, "This shop has order history. Suspend it to retain its records.");
        tx.delete(ref);
      } else if (action === "block" || action === "unblock") {
        const blocked = action === "block";
        tx.update(ref, { isBlocked: blocked, is_blocked: blocked, updatedAt: FieldValue.serverTimestamp() });
      } else throw new RequestError(400, "Unknown shop action.");
    });
    return Response.json({ success: true });
  } catch (error) { return apiError(error); }
}
