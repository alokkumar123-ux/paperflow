import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { collections } from "@/lib/collections";
import { RequestError } from "@/lib/server-access";

export function isMetaId(value: unknown): value is string {
  return typeof value === "string" && /^\d{1,32}$/.test(value);
}

function encryptionKey() {
  const key = process.env.PAPERFLOW_WHATSAPP_TOKEN_KEY ?? "";
  return /^[0-9a-f]{64}$/i.test(key) ? Buffer.from(key, "hex") : null;
}

export function whatsappSignupConfig() {
  const appId = process.env.PAPERFLOW_WHATSAPP_META_APP_ID;
  const configId = process.env.PAPERFLOW_WHATSAPP_SIGNUP_CONFIG_ID;
  if (!isMetaId(appId) || !isMetaId(configId) || !encryptionKey()) return null;
  return { appId, configId };
}

function credentialKey() {
  const key = encryptionKey();
  if (!key) throw new Error("WhatsApp token key is missing");
  return key;
}

function encryptToken(token: string, binding: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", credentialKey(), iv);
  cipher.setAAD(Buffer.from(binding));
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
}

function decryptToken(value: string, binding: string) {
  const bytes = Buffer.from(value, "base64");
  const decipher = createDecipheriv("aes-256-gcm", credentialKey(), bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(binding));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
}

const connectionRef = (shopId: string) => adminDb.collection(collections.whatsappConnections).doc(shopId);
const numberRef = (phoneId: string) => adminDb.collection(collections.whatsappNumbers).doc(phoneId);

export async function connectedWhatsAppNumber(shopId: string) {
  const data = (await connectionRef(shopId).get()).data();
  return data?.displayNumber as string | undefined;
}

export async function whatsAppDestination(phoneId: string, wabaId: string | undefined) {
  const number = (await numberRef(phoneId).get()).data();
  if (!number || number.wabaId !== wabaId) return null;
  if (!number.token) {
    if (number.pendingUntil > Date.now()) throw new Error("WhatsApp setup is in progress");
    return null;
  }
  return { shopId: number.shopId as string, phoneId,
    token: decryptToken(number.token, JSON.stringify([number.shopId, wabaId, phoneId])) };
}

async function metaRequest<T>(version: string, path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch("https://graph.facebook.com/" + version + "/" + path, {
    ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(7000),
  });
  if (!response.ok) {
    if (response.status >= 500 || response.status === 429) {
      throw new RequestError(502, "Meta is temporarily unavailable. Try connecting again.");
    }
    throw new RequestError(422, "Meta couldn’t authorize the number. Check your WhatsApp Business access and try again.");
  }
  return response.json();
}

export async function connectWhatsApp(input: {
  shopId: string; ownerUid: string; appId: string; appSecret: string; version: string;
  code: string; wabaId: string; phoneId?: string; legacyPhoneId?: string;
}) {
  const { shopId, ownerUid, appId, appSecret, version, code, wabaId } = input;
  const exchange = new URLSearchParams({ client_id: appId, client_secret: appSecret, code });
  const { access_token: token } = await metaRequest<{ access_token?: string }>(version, "oauth/access_token?" + exchange);
  if (!token) throw new RequestError(422, "Meta didn’t return access to your WhatsApp account.");

  const headers = { Authorization: "Bearer " + token };
  const { data, paging } = await metaRequest<{ data?: { id: string }[]; paging?: { next?: string } }>(
    version, wabaId + "/phone_numbers?fields=id&limit=100", { headers },
  );
  const phoneId = input.phoneId ?? (data?.length === 1 && !paging?.next ? data[0].id : undefined);
  if (!isMetaId(phoneId) || !data?.some((phone) => phone.id === phoneId)) {
    throw new RequestError(422, "Meta didn’t confirm which phone number to use. Open signup again and select a number.");
  }
  if (phoneId === input.legacyPhoneId) throw new RequestError(409, "This number is reserved for the PaperFlow test inbox.");

  const phone = await metaRequest<{ display_phone_number?: string; platform_type?: string; status?: string; is_on_biz_app?: boolean }>(
    version, phoneId + "?fields=display_phone_number,platform_type,status,is_on_biz_app", { headers },
  );
  if (phone.platform_type !== "CLOUD_API" || (!phone.is_on_biz_app && phone.status !== "CONNECTED") || !phone.display_phone_number) {
    throw new RequestError(422, "This number isn’t connected to the WhatsApp Cloud API yet. In Meta signup, choose to connect your existing WhatsApp Business app and finish the steps on your phone.");
  }

  const shop = adminDb.collection(collections.shops).doc(shopId);
  const connection = connectionRef(shopId);
  const number = numberRef(phoneId);
  const attempt = randomUUID();
  const pending = { attempt, pendingUntil: Date.now() + 90_000 };
  const encrypted = encryptToken(token, JSON.stringify([shopId, wabaId, phoneId]));
  const deleting = { attempt: FieldValue.delete(), pendingUntil: FieldValue.delete() };

  const checkOwner = (owner: FirebaseFirestore.DocumentSnapshot) => {
    if (owner.get("ownerUid") !== ownerUid || owner.get("isBlocked") || owner.get("is_blocked")) {
      throw new RequestError(403, "Only the shop owner can connect WhatsApp.");
    }
  };

  const syncRequests = await adminDb.runTransaction(async (tx) => {
    const [owner, current, assigned] = await Promise.all([tx.get(shop), tx.get(connection), tx.get(number)]);
    checkOwner(owner);
    if (current.get("pendingUntil") > Date.now() || assigned.get("pendingUntil") > Date.now()) {
      throw new RequestError(409, "A connection is already being set up. Wait a moment and try again.");
    }
    if ((current.get("displayNumber") && current.get("phoneId") !== phoneId) ||
        ((assigned.get("token") || assigned.get("syncRequests")) &&
          (assigned.get("shopId") !== shopId || assigned.get("wabaId") !== wabaId))) {
      throw new RequestError(409, "This shop or phone number is already linked to a different WhatsApp connection.");
    }
    tx.set(connection, { phoneId, ...pending }, { merge: true });
    tx.set(number, { shopId, wabaId, ...pending }, { merge: true });
    return (assigned.get("syncRequests") as Record<string, string> | undefined) ?? {};
  });

  try {
    const subscription = await metaRequest<{ success?: boolean }>(version, wabaId + "/subscribed_apps", { method: "POST", headers });
    if (!subscription.success) throw new RequestError(502, "Meta didn’t activate incoming messages. Try connecting again.");
    if (phone.is_on_biz_app) {
      for (const syncType of ["smb_app_state_sync", "history"]) {
        if (syncRequests[syncType]) continue;
        const result = await metaRequest<{ request_id?: string }>(version, phoneId + "/smb_app_data", {
          method: "POST", headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ messaging_product: "whatsapp", sync_type: syncType }),
        });
        if (!result.request_id) throw new RequestError(502, "Meta didn’t confirm signup synchronization. Try connecting again.");
        syncRequests[syncType] = result.request_id;
        await number.update({ syncRequests });
      }
    }
    await adminDb.runTransaction(async (tx) => {
      const [owner, current, assigned] = await Promise.all([tx.get(shop), tx.get(connection), tx.get(number)]);
      checkOwner(owner);
      if (current.get("attempt") !== attempt || assigned.get("attempt") !== attempt) {
        throw new RequestError(409, "The connection attempt expired. Open WhatsApp signup again.");
      }
      tx.set(connection, { phoneId, displayNumber: phone.display_phone_number, updatedAt: FieldValue.serverTimestamp() });
      tx.set(number, { shopId, wabaId, token: encrypted, syncRequests });
    });
  } catch (error) {
    await adminDb.runTransaction(async (tx) => {
      const [current, assigned] = await Promise.all([tx.get(connection), tx.get(number)]);
      if (current.get("attempt") === attempt) {
        if (current.get("displayNumber")) tx.update(connection, deleting);
        else tx.delete(connection);
      }
      if (assigned.get("attempt") === attempt) {
        if (assigned.get("token") || assigned.get("syncRequests")) tx.update(number, deleting);
        else tx.delete(number);
      }
    });
    throw error;
  }
  return phone.display_phone_number;
}
