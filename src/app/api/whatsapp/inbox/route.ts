import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { collections } from "@/lib/collections";
import { apiError, documentId, RequestError, requireShop, requireUser } from "@/lib/server-access";
import { inboxAttachments, whatsappConfig, whatsappWebhookConfig } from "@/lib/whatsapp-inbox";
import { connectedWhatsAppNumber, whatsappSignupConfig } from "@/lib/whatsapp-connections";
import { selectedPrintPages } from "@/lib/order-selection";
import { writePrintOrder } from "@/lib/create-print-order";
import { shopObject } from "@/lib/order-files";
import { layoutSourceResponse } from "@/lib/laid-out-document";

import { whatsappEnabled } from "@/lib/whatsapp-feature";

export async function GET(request: Request) {
  if (!whatsappEnabled) return new Response(null, { status: 404 });
  try {
    const user = await requireUser(request);
    const shopId = documentId(new URL(request.url).searchParams.get("shopId"));
    const shop = await requireShop(user, shopId);
    const number = await connectedWhatsAppNumber(shopId);
    const webhook = whatsappWebhookConfig();
    const signup = webhook && shop.ownerUid === user.uid ? whatsappSignupConfig() : null;
    return Response.json({
      configured: !!number || whatsappConfig()?.shopId === shopId, number,
      signup: signup && webhook ? { ...signup, version: webhook.version } : null,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}

export async function POST(request: Request) {
  if (!whatsappEnabled) return new Response(null, { status: 404 });
  try {
    const user = await requireUser(request);
    const body = await request.json();
    const shopId = documentId(body?.shopId);
    await requireShop(user, shopId);
    const id = documentId(body.id);
    if (!/^[a-f0-9]{64}$/.test(id)) throw new RequestError(400, "Invalid attachment ID.");
    const ref = inboxAttachments(shopId).doc(id);

    if (body.action === "preview") {
      const item = (await ref.get()).data();
      if (item?.status !== "ready") throw new RequestError(404, "This attachment is no longer in the inbox.");
      const mime = item.format === "pdf" ? "application/pdf" : item.path.endsWith(".png") ? "image/png" : "image/jpeg";
      return layoutSourceResponse({ name: item.name, path: item.path, format: item.format, size: item.size, pageRange: "" }, shopId, mime);
    }

    const shopRef = adminDb.collection(collections.shops).doc(shopId);
    if (body.action === "discard") {
      const path = await adminDb.runTransaction(async (tx) => {
        const item = (await tx.get(ref)).data();
        if (!item || item.status === "discarded") return null;
        if (!["ready", "unsupported", "discarding"].includes(item.status)) {
          throw new RequestError(409, "This attachment cannot be removed from the inbox.");
        }
        tx.update(ref, { status: "discarding" });
        return typeof item.path === "string" ? item.path : null;
      });
      if (path) await shopObject(path, shopId).delete({ ignoreNotFound: true });
      await adminDb.runTransaction(async (tx) => {
        const item = await tx.get(ref);
        if (item.get("status") === "discarding") tx.set(ref, { status: "discarded", closedAt: FieldValue.serverTimestamp() });
      });
      return Response.json({ success: true });
    }

    const { copies, color, sides, pageRange } = body;
    if (body.action !== "create-order" || !Number.isInteger(copies) || copies < 1 || copies > 100 ||
        !["bw", "color"].includes(color) || !["single", "duplex"].includes(sides)) {
      throw new RequestError(400, "Check the print settings.");
    }

    const orderRef = adminDb.collection(collections.orders).doc(`whatsapp_${id}`);
    const counter = adminDb.collection(collections.counters).doc(`shop_${shopId}`);
    const result = await adminDb.runTransaction(async (tx) => {
      const [snapshot, shopSnapshot, sequence, knownOrder] = await Promise.all([
        tx.get(ref), tx.get(shopRef), tx.get(counter), tx.get(orderRef),
      ]);
      const item = snapshot.data();
      const shop = shopSnapshot.data();
      if (!shop || shop.isBlocked || shop.is_blocked) throw new RequestError(403, "This shop is unavailable.");
      if (knownOrder.exists && knownOrder.get("shopId") === shopId) {
        return { ticketNumber: knownOrder.get("ticketNumber"), amount: knownOrder.get("amount") };
      }
      if (item?.status !== "ready") throw new RequestError(409, "This attachment is no longer available to print.");
      const selection = selectedPrintPages(item.format === "pdf" ? pageRange : "", item.totalPages);
      if (!selection) throw new RequestError(400, `Enter a page range from 1 to ${item.totalPages}.`);

      const ticket = writePrintOrder(tx, orderRef, counter, sequence.get("current"), shop, {
        shopId, customerUid: shop.ownerUid, source: "whatsapp", copies, color, sides, notes: item.caption,
        files: [{ name: item.name, path: item.path, size: item.size, format: item.format,
          totalPages: item.totalPages, pageCount: selection.pageCount, pageRange: item.format === "pdf" ? selection.pageRange : "" }],
      });
      tx.update(ref, {
        status: "converted", closedAt: FieldValue.serverTimestamp(), orderId: orderRef.id, ticketNumber: ticket.ticketNumber,
        path: FieldValue.delete(),
      });
      return ticket;
    });
    return Response.json({ orderId: orderRef.id, ...result });
  } catch (error) { return apiError(error); }
}
