import { adminDb, adminAuth } from "@/lib/firebase-admin";
import { collections } from "@/lib/collections";
import { apiError, RequestError, requireAdmin } from "@/lib/server-access";
import { FieldValue } from "firebase-admin/firestore";

export async function POST(request: Request) {
  try {
    await requireAdmin(request);
    const body = await request.json();
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const email = typeof body.ownerEmail === "string" ? body.ownerEmail.trim().toLowerCase() : "";
    const password = typeof body.ownerPassword === "string" ? body.ownerPassword : "";
    const rateBw = Number(body.rateBw);
    const rateColor = Number(body.rateColor);
    const duplexDiscount = Number(body.duplexDiscount);
    if (!name || name.length > 150 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        ![rateBw, rateColor].every((rate) => Number.isFinite(rate) && rate >= 0 && rate <= 10_000) ||
        !Number.isFinite(duplexDiscount) || duplexDiscount < 0 || duplexDiscount > 1) {
      throw new RequestError(400, "Enter a valid shop name, owner email, and rates.");
    }
    let owner;
    try { owner = await adminAuth.getUserByEmail(email); }
    catch (error) {
      if ((error as { code?: string }).code !== "auth/user-not-found") throw error;
      if (password.length < 12 || password.length > 128) {
        throw new RequestError(400, "Use a password of 12–128 characters for a new owner account.");
      }
      owner = await adminAuth.createUser({ email, password, displayName: name });
    }
    const ref = adminDb.collection(collections.shops).doc(owner.uid);
    await adminDb.runTransaction(async (tx) => {
      if ((await tx.get(ref)).exists) throw new RequestError(409, "This owner already has a shop.");
      tx.create(ref, {
        id: ref.id, ownerUid: owner.uid, ownerEmail: email, name, rateBw, rateColor,
        duplexDiscount, isOpen: true, createdAt: FieldValue.serverTimestamp(),
      });
    });
    return Response.json({ success: true, shopId: ref.id, name });
  } catch (error) { return apiError(error); }
}
