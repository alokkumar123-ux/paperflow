import { createHmac, timingSafeEqual } from "node:crypto";
import { FieldValue, type DocumentReference } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { collections } from "@/lib/collections";
import { RequestError } from "@/lib/server-access";

export function razorpayConfig() {
  const { PAPERFLOW_RAZORPAY_SHOP_ID: shopId, PAPERFLOW_RAZORPAY_KEY_ID: keyId,
    PAPERFLOW_RAZORPAY_KEY_SECRET: keySecret, PAPERFLOW_RAZORPAY_WEBHOOK_SECRET: webhookSecret } = process.env;
  return shopId && keyId && keySecret && webhookSecret ? { shopId, keyId, keySecret, webhookSecret } : null;
}

export function amountInPaise(amount: number) {
  return Math.round(amount * 100);
}

export function validRazorpaySignature(secret: string, message: string | Buffer, signature: unknown) {
  if (typeof signature !== "string" || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  return timingSafeEqual(createHmac("sha256", secret).update(message).digest(), Buffer.from(signature, "hex"));
}

export async function razorpayRequest<T>(config: NonNullable<ReturnType<typeof razorpayConfig>>, path: string, body?: object) {
  const response = await fetch("https://api.razorpay.com/v1/" + path, {
    method: body ? "POST" : "GET",
    headers: { Authorization: "Basic " + Buffer.from(config.keyId + ":" + config.keySecret).toString("base64"),
      ...(body && { "Content-Type": "application/json" }) },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new RequestError(502, "Payment checkout is temporarily unavailable. Try again.");
  return await response.json() as T;
}

export type RazorpayPayment = { id: string; order_id: string; amount: number; currency: string; status: string };
export const printPaymentRef = (orderId: string) => adminDb.collection(collections.printPayments).doc(orderId);

export async function recordCapturedPayment(ref: DocumentReference, payment: RazorpayPayment, shopId: string) {
  return adminDb.runTransaction(async (tx) => {
    const checkout = (await tx.get(ref)).data();
    if (!checkout || checkout.providerOrderId !== payment.order_id || checkout.amount !== payment.amount ||
        payment.currency !== "INR" || payment.status !== "captured" || !/^pay_[a-zA-Z0-9]+$/.test(payment.id)) return false;
    const orderRef = adminDb.collection(collections.orders).doc(ref.id);
    const order = (await tx.get(orderRef)).data();
    if (!order || order.shopId !== shopId || order.paymentMode !== "online" || amountInPaise(order.amount) !== payment.amount) return false;
    if (checkout.paymentId) return checkout.paymentId === payment.id;
    tx.update(ref, { paymentId: payment.id, capturedAt: FieldValue.serverTimestamp() });
    tx.update(orderRef, { paymentStatus: "paid_online", paidAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    return true;
  });
}
