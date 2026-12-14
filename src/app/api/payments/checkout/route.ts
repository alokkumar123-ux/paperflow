import { randomUUID } from "node:crypto";
import { adminDb } from "@/lib/firebase-admin";
import { collections } from "@/lib/collections";
import { apiError, documentId, RequestError, requireUser } from "@/lib/server-access";
import {
  amountInPaise, printPaymentRef, razorpayConfig, razorpayRequest, recordCapturedPayment, validRazorpaySignature, type RazorpayPayment,
} from "@/lib/print-payments";

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const body = await request.json();
    const orderId = documentId(body?.orderId);
    const config = razorpayConfig();
    const orderRef = adminDb.collection(collections.orders).doc(orderId);
    const order = (await orderRef.get()).data();
    if (!order || order.customerUid !== user.uid) throw new RequestError(404, "Print order not found.");
    if (order.paymentStatus === "paid_online") return Response.json({ paid: true });
    if (!config || config.shopId !== order.shopId || order.paymentMode !== "online") {
      throw new RequestError(409, "Online payment is unavailable for this order.");
    }
    const checkout = printPaymentRef(orderId);
    if (body.action === "status") {
      const providerOrderId = (await checkout.get()).get("providerOrderId");
      if (typeof providerOrderId !== "string" || !/^order_[a-zA-Z0-9]+$/.test(providerOrderId)) {
        return Response.json({ paid: false });
      }
      const { items } = await razorpayRequest<{ items?: RazorpayPayment[] }>(config, "orders/" + providerOrderId + "/payments");
      const captured = items?.find((payment) => payment.order_id === providerOrderId && payment.status === "captured");
      return Response.json({ paid: !!captured && await recordCapturedPayment(checkout, captured, config.shopId) });
    }
    if (body.action === "verify") {
      const { razorpay_payment_id: paymentId, razorpay_order_id: providerOrderId, razorpay_signature: signature } = body.payment ?? {};
      const knownId = (await checkout.get()).get("providerOrderId");
      if (typeof paymentId !== "string" || !/^pay_[a-zA-Z0-9]+$/.test(paymentId) ||
          !knownId || knownId !== providerOrderId ||
          !validRazorpaySignature(config.keySecret, knownId + "|" + paymentId, signature)) {
        throw new RequestError(400, "We couldn’t verify that payment. Check the ticket for an update.");
      }
      const payment = await razorpayRequest<RazorpayPayment>(config, "payments/" + paymentId);
      return Response.json({ paid: payment.id === paymentId && await recordCapturedPayment(checkout, payment, config.shopId) });
    }
    if (order.status !== "queued") throw new RequestError(409, "This order is no longer awaiting payment.");
    const shopRef = adminDb.collection(collections.shops).doc(order.shopId);
    const amount = amountInPaise(order.amount);
    if (!Number.isSafeInteger(amount) || amount < 100) throw new RequestError(422, "Online payments require a total of at least ₹1.");
    const attempt = randomUUID();
    const existing = await adminDb.runTransaction(async (tx) => {
      const [current, stored, shop] = await Promise.all([tx.get(orderRef), tx.get(checkout), tx.get(shopRef)]);
      if (current.get("paymentStatus") === "paid_online") return { paid: true };
      if (!shop.exists || shop.get("isBlocked") || shop.get("is_blocked") || !(shop.get("isOpen") ?? shop.get("is_open") ?? true)) {
        throw new RequestError(409, "This print shop is currently closed.");
      }
      if (stored.get("providerOrderId")) return { providerOrderId: stored.get("providerOrderId") as string };
      if (stored.get("reservedUntil") > Date.now()) throw new RequestError(409, "Checkout is being prepared. Try again in a moment.");
      tx.set(checkout, { amount, attempt, reservedUntil: Date.now() + 25_000 });
      return null;
    });
    if (existing?.paid) return Response.json({ paid: true });
    let providerOrderId = existing?.providerOrderId;
    if (!providerOrderId) {
      try {
        const receipt = "pf_" + attempt.replaceAll("-", "");
        const remote = await razorpayRequest<{ id: string; amount: number; currency: string }>(config, "orders", { amount, currency: "INR", receipt });
        if (!/^order_[a-zA-Z0-9]+$/.test(remote.id) || remote.amount !== amount || remote.currency !== "INR") {
          throw new RequestError(502, "The payment provider returned an unexpected order.");
        }
        await adminDb.runTransaction(async (tx) => {
          if ((await tx.get(checkout)).get("attempt") !== attempt) throw new RequestError(409, "Checkout expired. Try again.");
          tx.set(checkout, { amount, providerOrderId: remote.id });
        });
        providerOrderId = remote.id;
      } catch (error) {
        await adminDb.runTransaction(async (tx) => {
          if ((await tx.get(checkout)).get("attempt") === attempt) tx.delete(checkout);
        });
        throw error;
      }
    }
    return Response.json({ keyId: config.keyId, providerOrderId, amount, ticket: order.ticketNumber });
  } catch (error) { return apiError(error); }
}
