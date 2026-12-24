import { apiError, documentId, RequestError, requireShop, requireUser } from "@/lib/server-access";
import { connectWhatsApp, isMetaId, whatsappSignupConfig } from "@/lib/whatsapp-connections";
import { whatsappConfig, whatsappWebhookConfig } from "@/lib/whatsapp-inbox";

export const maxDuration = 60;

import { whatsappEnabled } from "@/lib/whatsapp-feature";

export async function POST(request: Request) {
  if (!whatsappEnabled) return new Response(null, { status: 404 });
  try {
    const user = await requireUser(request);
    const body = await request.json();
    const shopId = documentId(body?.shopId);
    const shop = await requireShop(user, shopId);
    if (shop.ownerUid !== user.uid) throw new RequestError(403, "Only the shop owner can connect WhatsApp.");
    const signup = whatsappSignupConfig();
    const webhook = whatsappWebhookConfig();
    if (!signup || !webhook) throw new RequestError(503, "PaperFlow hasn’t enabled WhatsApp signup yet.");
    if (typeof body.code !== "string" || !body.code || body.code.length > 4096 ||
        !isMetaId(body.wabaId) || (body.phoneId !== undefined && !isMetaId(body.phoneId))) {
      throw new RequestError(400, "Meta didn’t complete WhatsApp signup. Please try again.");
    }

    const number = await connectWhatsApp({
      shopId, ownerUid: user.uid, appId: signup.appId, appSecret: webhook.appSecret, version: webhook.version,
      code: body.code, wabaId: body.wabaId, phoneId: body.phoneId, legacyPhoneId: whatsappConfig()?.phoneId,
    });
    return Response.json({ number });
  } catch (error) { return apiError(error); }
}
