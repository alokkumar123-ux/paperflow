import { randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { collections } from "@/lib/collections";
import { apiError, documentId, requireShop, requireUser, RequestError } from "@/lib/server-access";
import { parsePrintLayout } from "@/lib/print-layout";

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const body = await request.json();
    const shopId = documentId(body.shopId);
    await requireShop(user, shopId);
    const shop = adminDb.collection(collections.shops).doc(shopId);
    if (body.action === "heartbeat") {
      if (typeof body.printer !== "string" || !body.printer.trim() || body.printer.length > 255) throw new RequestError(400, "Choose a printer.");
      await adminDb.runTransaction(async (tx) => {
        const current = await tx.get(shop);
        tx.update(shop, { remotePrinter: { name: body.printer, seenAt: Date.now() },
          ...(typeof current.get("remoteAutoPrint") !== "boolean" && typeof body.automatic === "boolean" ? { remoteAutoPrint: body.automatic } : {}) });
      });
      return Response.json({ ok: true });
    }
    if (body.action === "automatic") {
      if (typeof body.enabled !== "boolean") throw new RequestError(400, "Choose a print mode.");
      await shop.update({ remoteAutoPrint: body.enabled });
      return Response.json({ ok: true });
    }
    if (body.action !== "queue" && body.action !== "cancel") throw new RequestError(400, "Unknown print action.");
    const orderRef = adminDb.collection(collections.orders).doc(documentId(body.orderId));
    const layout = body.layout == null ? null : parsePrintLayout(body.layout);
    if (body.layout != null && !layout) throw new RequestError(400, "Check the page layout.");
    const id = randomUUID();
    await adminDb.runTransaction(async (tx) => {
      const order = (await tx.get(orderRef)).data();
      const currentShop = (await tx.get(shop)).data();
      if (!order || order.shopId !== shopId) throw new RequestError(404, "Order not found.");
      if (!currentShop || currentShop.isBlocked || currentShop.is_blocked) throw new RequestError(403, "Shop is unavailable.");
      if (body.action === "cancel") {
        if (order.remotePrint?.id !== body.requestId) throw new RequestError(409, "This request has already changed.");
        tx.update(orderRef, { remotePrint: FieldValue.delete() });
        return;
      }
      if (order.status !== "queued" || order.source === "whatsapp") throw new RequestError(409, "Order is not queued for printing.");
      if (order.paymentMode === "online" && (order.paymentStatus !== "paid_online" || layout)) throw new RequestError(409, "Use the customer’s paid settings after payment is confirmed.");
      if (order.remotePrint) throw new RequestError(409, "This order is already waiting for the shop computer.");
      const attempt = order.printAttempt;
      if (attempt?.state === "active" && attempt.expiresAt > Date.now()) throw new RequestError(409, "Printing is already in progress.");
      if (attempt && attempt.state !== "failed" && body.confirmRetry !== true) throw new RequestError(409, "Check the printed pages before requesting a reprint.");
      tx.update(orderRef, { remotePrint: { id, requestedAt: Date.now(), confirmRetry: body.confirmRetry === true, ...(layout && { layout }) } });
    });
    return Response.json({ id });
  } catch (error) { return apiError(error); }
}
