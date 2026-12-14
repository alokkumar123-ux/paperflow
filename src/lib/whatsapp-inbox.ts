import { createHash } from "node:crypto";
import { adminDb } from "@/lib/firebase-admin";
import { collections, uploadRoot } from "@/lib/collections";
import { shopObject } from "@/lib/order-files";
import { downloadWhatsAppFile, UnprintableAttachment, type whatsappAttachments } from "@/lib/whatsapp-meta";
import { FieldValue } from "firebase-admin/firestore";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";

export function whatsappWebhookConfig() {
  const appSecret = process.env.PAPERFLOW_WHATSAPP_APP_SECRET;
  const verifyToken = process.env.PAPERFLOW_WHATSAPP_VERIFY_TOKEN;
  const version = process.env.PAPERFLOW_WHATSAPP_GRAPH_VERSION || "v27.0";
  return appSecret && verifyToken && /^v\d+\.\d+$/.test(version) ? { appSecret, verifyToken, version } : null;
}

export function whatsappConfig() {
  const shopId = process.env.PAPERFLOW_WHATSAPP_SHOP_ID ?? "";
  const phoneId = process.env.PAPERFLOW_WHATSAPP_PHONE_ID ?? "";
  const token = process.env.PAPERFLOW_WHATSAPP_ACCESS_TOKEN;
  const webhook = whatsappWebhookConfig();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(shopId) || !/^\d{1,32}$/.test(phoneId) ||
      !webhook || !token) return null;
  return { shopId, phoneId, token, ...webhook };
}

export function inboxAttachments(shopId: string) {
  return adminDb.collection(collections.whatsappInbox).doc(shopId).collection(collections.whatsappAttachments);
}

async function attachmentPages(bytes: Buffer, mime: string) {
  try {
    if (mime === "application/pdf") {
      const count = (await PDFDocument.load(bytes, { updateMetadata: false })).getPageCount();
      if (count >= 1 && count <= 1000) return count;
      throw new UnprintableAttachment("Use a PDF with 1–1,000 pages.");
    }
    const info = await sharp(bytes, { limitInputPixels: 64_000_000 }).metadata();
    if (info.format === mime.replace("image/", "") && info.width && info.height) return 1;
  } catch (error) {
    if (error instanceof UnprintableAttachment) throw error;
  }
  throw new UnprintableAttachment(mime === "application/pdf" ? "Ask the sender for an unencrypted, readable PDF." : "Ask the sender for a readable JPEG or PNG.");
}

export async function importWhatsAppAttachment(config: { shopId: string; phoneId: string; token: string; version: string },
  attachment: ReturnType<typeof whatsappAttachments>[number]) {
  const { shopId, phoneId, token, version } = config;
  const { phoneId: _phoneId, wabaId: _wabaId, messageId, mediaId, mime, extension, ...details } = attachment;
  const id = createHash("sha256").update(`${shopId}:${phoneId}:${messageId}`).digest("hex");
  const ref = inboxAttachments(shopId).doc(id);
  // The lease outlives the webhook's maximum runtime. A retry can recover an interrupted import.
  const leaseUntil = Date.now() + 90_000;
  const claimed = await adminDb.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data();
    if (current && current.status !== "importing") return false;
    if (current?.leaseUntil > Date.now()) throw new Error("WhatsApp attachment import is in progress");
    tx.set(ref, { status: "importing", leaseUntil });
    return true;
  });
  if (!claimed) return;

  try {
    if (!extension) throw new UnprintableAttachment("Ask the sender to resend this file as a PDF, JPEG, or PNG.");
    const bytes = await downloadWhatsAppFile(mediaId, phoneId, token, version, mime);
    const totalPages = await attachmentPages(bytes, mime);
    const path = `${uploadRoot}/${shopId}/whatsapp/${id}/attachment.${extension}`;
    await shopObject(path, shopId).save(bytes, { resumable: false, metadata: { contentType: mime, cacheControl: "private, no-store" } });
    await ref.set({ ...details, path, size: bytes.length, totalPages, format: extension === "pdf" ? "pdf" : "image",
      status: "ready", receivedAt: FieldValue.serverTimestamp() });
  } catch (error) {
    if (error instanceof UnprintableAttachment) {
      await ref.set({ ...details, status: "unsupported", error: error.message, receivedAt: FieldValue.serverTimestamp() });
      return;
    }
    await ref.update({ leaseUntil: 0 });
    throw error;
  }
}
