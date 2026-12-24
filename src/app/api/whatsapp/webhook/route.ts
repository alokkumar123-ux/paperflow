import { adminDb } from "@/lib/firebase-admin";
import { collections } from "@/lib/collections";
import { importWhatsAppAttachment, whatsappConfig, whatsappWebhookConfig } from "@/lib/whatsapp-inbox";
import { connectedWhatsAppNumber, whatsAppDestination } from "@/lib/whatsapp-connections";
import { equalSecret, signedByMeta, whatsappAttachments } from "@/lib/whatsapp-meta";

import { whatsappEnabled } from "@/lib/whatsapp-feature";

export const maxDuration = 60;

export function GET(request: Request) {
  const config = whatsappWebhookConfig();
  const { searchParams } = new URL(request.url);
  const challenge = searchParams.get("hub.challenge");
  if (!config || searchParams.get("hub.mode") !== "subscribe" || !challenge || !/^\d{1,32}$/.test(challenge) ||
      !equalSecret(config.verifyToken, searchParams.get("hub.verify_token") ?? "")) return new Response(null, { status: 403 });
  return new Response(challenge);
}

export async function POST(request: Request) {
  const config = whatsappWebhookConfig();
  const signature = request.headers.get("x-hub-signature-256");
  if (!config || !signature) return new Response(null, { status: 403 });
  const bytes = Buffer.from(await request.arrayBuffer());
  if (bytes.length > 4 * 1024 * 1024) return new Response(null, { status: 413 });
  if (!signedByMeta(bytes, signature, config.appSecret)) return new Response(null, { status: 403 });
  if (!whatsappEnabled) return new Response(null, { status: 200 });

  let payload: unknown;
  try { payload = JSON.parse(bytes.toString("utf8")); }
  catch { return new Response(null, { status: 400 }); }
  const attachments = whatsappAttachments(payload);
  if (!attachments.length) return new Response(null, { status: 200 });

  const legacy = whatsappConfig();
  let retry = false;
  for (const attachment of attachments) {
    try {
      const destination = attachment.phoneId === legacy?.phoneId
        ? (await connectedWhatsAppNumber(legacy.shopId) ? null : legacy)
        : await whatsAppDestination(attachment.phoneId, attachment.wabaId);
      if (!destination) continue;
      const shop = (await adminDb.collection(collections.shops).doc(destination.shopId).get()).data();
      if (!shop || shop.isBlocked || shop.is_blocked) continue;
      await importWhatsAppAttachment({ ...destination, version: config.version }, attachment);
    } catch (error) {
      retry = true;
      console.error("PaperFlow WhatsApp import will be retried", error instanceof Error ? error.name : "Unknown error");
    }
  }
  return new Response(null, { status: retry ? 503 : 200 });
}
