import { adminAuth, adminDb } from "@/lib/firebase-admin";
import { collections } from "@/lib/collections";
import type { DecodedIdToken } from "firebase-admin/auth";

export class RequestError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function apiError(error: unknown) {
  if (error instanceof RequestError) {
    return Response.json({ error: error.message }, { status: error.status });
  }
  if (error instanceof SyntaxError) {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }
  console.error("PaperFlow request failed", error instanceof Error ? error.name : "Unknown error");
  return Response.json({ error: "PaperFlow could not complete the request." }, { status: 500 });
}

export function documentId(value: unknown): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) {
    throw new RequestError(400, "Invalid ID.");
  }
  return value;
}

export async function requireUser(request: Request) {
  const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) throw new RequestError(401, "Sign in to continue.");
  try {
    return await adminAuth.verifyIdToken(token);
  } catch {
    throw new RequestError(401, "Your session expired. Sign in again.");
  }
}

export async function isAdmin(user: DecodedIdToken) {
  return (await adminDb.collection(collections.admins).doc(user.uid).get()).data()?.role === "super_admin";
}

export async function requireAdmin(request: Request) {
  const user = await requireUser(request);
  if (!(await isAdmin(user))) throw new RequestError(403, "Administrator access required.");
  return user;
}

export async function requireShop(user: DecodedIdToken, value: unknown) {
  const ref = adminDb.collection(collections.shops).doc(documentId(value));
  const shop = (await ref.get()).data();
  if (!shop) throw new RequestError(404, "Shop not found.");
  if (shop.ownerUid !== user.uid && !(await isAdmin(user))) {
    throw new RequestError(403, "You do not have access to this shop.");
  }
  if (shop.isBlocked || shop.is_blocked) throw new RequestError(403, "This shop is suspended.");
  return shop;
}

export async function requireOrder(request: Request, value: unknown) {
  const user = await requireUser(request);
  const ref = adminDb.collection(collections.orders).doc(documentId(value));
  const order = (await ref.get()).data();
  if (!order) throw new RequestError(404, "Order not found.");
  await requireShop(user, order.shopId);
  return { user, ref, order };
}
