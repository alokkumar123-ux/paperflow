import { adminDb } from "@/lib/firebase-admin";
import { collections } from "@/lib/collections";
import { apiError } from "@/lib/server-access";
import { razorpayConfig, razorpayMode, recordCapturedPayment, validRazorpaySignature, type RazorpayPayment } from "@/lib/print-payments";

export async function POST(request: Request) {
  try {
    const config = razorpayConfig();
    if (!config) return new Response(null, { status: 503 });
    const bytes = Buffer.from(await request.arrayBuffer());
    if (bytes.length > 256 * 1024) return new Response(null, { status: 413 });
    if (!validRazorpaySignature(config.webhookSecret, bytes, request.headers.get("x-razorpay-signature"))) {
      return new Response(null, { status: 401 });
    }
    const event = JSON.parse(bytes.toString("utf8"));
    if (event?.event !== "payment.captured") return new Response(null, { status: 204 });
    const payment = event.payload?.payment?.entity as RazorpayPayment | undefined;
    if (!payment || typeof payment.order_id !== "string") return new Response(null, { status: 400 });
    const match = await adminDb.collection(collections.printPayments).where("providerOrderId", "==", payment.order_id).limit(1).get();
    if (!match.empty) {
      const record = match.docs[0];
      if (record.get("providerMode") && record.get("providerMode") !== razorpayMode(config.keyId)) return new Response(null, { status: 409 });
      const shopId = record.get("shopId") ?? record.get("draft.shopId") ?? config.shopId;
      if (!await recordCapturedPayment(record.ref, payment, shopId)) return new Response(null, { status: 409 });
    }
    return new Response(null, { status: 204 });
  } catch (error) { return apiError(error); }
}
