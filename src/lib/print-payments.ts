import { createHmac, timingSafeEqual } from "node:crypto";
import { FieldValue, type DocumentReference } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { collections } from "@/lib/collections";
import { writePrintOrder, type PrintOrderDraft } from "@/lib/create-print-order";
import { RequestError } from "@/lib/server-access";

export function razorpayConfig() {
  const { PAPERFLOW_RAZORPAY_SHOP_ID: shopId, PAPERFLOW_RAZORPAY_KEY_ID: keyId,
    PAPERFLOW_RAZORPAY_KEY_SECRET: keySecret, PAPERFLOW_RAZORPAY_WEBHOOK_SECRET: webhookSecret } = process.env;
  return shopId && keyId && keySecret && webhookSecret ? { shopId, keyId, keySecret, webhookSecret } : null;
}

export function razorpayMode(keyId: string) {
  return keyId.startsWith("rzp_live_") ? "live" : "test";
}

export function routeEnabled() {
  return process.env.PAPERFLOW_RAZORPAY_ROUTE_ENABLED === "true" && razorpayConfig()?.keyId.startsWith("rzp_live_") === true;
}

export function manualPayoutsEnabled() {
  return process.env.PAPERFLOW_MANUAL_PAYOUTS_APPROVED === "true" &&
    !routeEnabled() && razorpayConfig()?.keyId.startsWith("rzp_live_") === true;
}

export async function onlineCheckoutEnabled(shopId: string) {
  const config = razorpayConfig();
  if (!config) return false;
  if (config.shopId === shopId) return true;
  if (!routeEnabled() && !manualPayoutsEnabled()) return false;
  const linked = (await adminDb.collection(collections.payoutAccounts).doc(shopId).get()).data();
  return routeEnabled() ? linked?.keyId === config.keyId && !!linked.accountId : linked?.manualBank?.keyId === config.keyId;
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
    if (checkout.shopId && checkout.shopId !== shopId) return false;
    if (checkout.paymentId) return checkout.paymentId === payment.id && order?.paymentStatus === "paid_online";
    if (checkout.draft && !order) {
      const { price, ...draft } = checkout.draft as PrintOrderDraft & { price: { subtotal: number; discountTotal: number; total: number } };
      if (draft.shopId !== shopId || draft.paymentMode !== "online" || amountInPaise(price.total) !== payment.amount) return false;
      const counter = adminDb.collection(collections.counters).doc(`shop_${shopId}`);
      const sequence = await tx.get(counter);
      writePrintOrder(tx, orderRef, counter, sequence.get("current"), {}, draft, price);
      tx.update(ref, { paymentId: payment.id, shopId, capturedAt: FieldValue.serverTimestamp(), draft: FieldValue.delete() });
      return true;
    }
    if (!order || order.shopId !== shopId || order.paymentMode !== "online" || amountInPaise(order.amount) !== payment.amount) return false;
    tx.update(ref, { paymentId: payment.id, shopId, capturedAt: FieldValue.serverTimestamp() });
    tx.update(orderRef, { paymentStatus: "paid_online", paidAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
    return true;
  });
}
