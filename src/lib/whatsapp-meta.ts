import { createHmac, timingSafeEqual } from "node:crypto";
import { maxFileBytes } from "@/lib/collections";

const mediaTypes = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
} as const;

type MediaType = keyof typeof mediaTypes;
type Contact = { wa_id?: string; profile?: { name?: string } };
type Media = { id?: string; mime_type?: string; filename?: string; caption?: string };
type Message = { id?: string; from?: string; timestamp?: string; type?: string; document?: Media; image?: Media; group_id?: string };
type Change = { field?: string; value?: { metadata?: { phone_number_id?: string }; contacts?: Contact[]; messages?: Message[] } };

export class UnprintableAttachment extends Error {}

function clean(value: unknown, limit: number) {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}

export function equalSecret(expected: string, actual: string) {
  const left = Buffer.from(expected);
  const right = Buffer.from(actual);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function signedByMeta(body: Buffer, signature: string, secret: string) {
  return equalSecret(`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`, signature);
}

export function whatsappAttachments(payload: unknown) {
  const envelope = payload as { object?: string; entry?: { id?: string; changes?: Change[] }[] } | null;
  if (envelope?.object !== "whatsapp_business_account" || !Array.isArray(envelope.entry)) return [];
  return envelope.entry.flatMap((entry) => (Array.isArray(entry?.changes) ? entry.changes : []).flatMap((change) => {
    const data = change?.value;
    const phoneId = data?.metadata?.phone_number_id;
    if (change?.field !== "messages" || typeof phoneId !== "string" || !/^\d{1,32}$/.test(phoneId) || !Array.isArray(data?.messages)) return [];
    return data.messages.flatMap((message) => {
      if (!message || message.group_id || typeof message.id !== "string" || !message.id || typeof message.from !== "string" || !message.from) return [];
      const media = message.type === "document" ? message.document : message.type === "image" ? message.image : undefined;
      if (typeof media?.id !== "string" || !/^\d{1,32}$/.test(media.id)) return [];
      const mime = media.mime_type as MediaType;
      const extension = Object.hasOwn(mediaTypes, mime) ? mediaTypes[mime] : null;
      const contact = Array.isArray(data.contacts) ? data.contacts.find((item) => item?.wa_id === message.from) : undefined;
      const timestamp = Number(message.timestamp) * 1000;
      return [{
        phoneId, wabaId: entry.id, messageId: message.id, mediaId: media.id, mime, extension,
        name: clean(media.filename, 180) || `WhatsApp ${message.type}${extension ? `.${extension}` : ""}`,
        caption: clean(media.caption, 500), sender: clean(message.from, 64), senderName: clean(contact?.profile?.name, 100),
        sentAt: Number.isFinite(timestamp) && timestamp > 0 && timestamp <= Date.now() + 300_000 ? timestamp : Date.now(),
      }];
    });
  }));
}

export async function downloadWhatsAppFile(mediaId: string, phoneId: string, token: string, version: string, expectedMime: string) {
  const init = { headers: { Authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(12_000) } as const;
  const lookup = await fetch(`https://graph.facebook.com/${version}/${mediaId}?phone_number_id=${phoneId}`, init);
  if (!lookup.ok) throw new Error(`WhatsApp media lookup returned ${lookup.status}`);
  const media = await lookup.json();
  if (media.mime_type !== expectedMime) throw new UnprintableAttachment("The file type did not match the attachment.");
  if (Number(media.file_size) > maxFileBytes) throw new UnprintableAttachment("The file exceeds PaperFlow’s 20 MB limit.");
  const url = new URL(media.url);
  if (url.protocol !== "https:" || url.port || url.username || url.password ||
      !["lookaside.fbsbx.com", "lookaside.facebook.com"].includes(url.hostname)) {
    throw new Error("Unexpected WhatsApp media host");
  }
  const response = await fetch(url, init);
  if (!response.ok || !response.body) throw new Error(`WhatsApp media download returned ${response.status}`);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxFileBytes) {
        await reader.cancel();
        throw new UnprintableAttachment("The file exceeds PaperFlow’s 20 MB limit.");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  if (!size) throw new UnprintableAttachment("This attachment is empty.");
  return Buffer.concat(chunks, size);
}
