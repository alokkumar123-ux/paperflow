import { apiError, documentId, requireShop, requireUser, RequestError } from "@/lib/server-access";
import { payoutOverview, requestPayout } from "@/lib/route-payouts";

export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const body = await request.json();
    const shopId = documentId(body.shopId);
    const shop = await requireShop(user, shopId);
    if (shop.ownerUid !== user.uid) throw new RequestError(403, "Only the shop owner can request payouts.");
    if (body.action === "overview") return Response.json(await payoutOverview(shopId));
    if (body.action !== "request") throw new RequestError(400, "Unknown payout action.");
    const id = documentId(body.requestId);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) throw new RequestError(400, "Invalid payout request ID.");
    return Response.json(await requestPayout(shopId, user.uid, shop.name ?? "Print Shop", id, body.amount));
  } catch (error) {
    return apiError(error);
  }
}
