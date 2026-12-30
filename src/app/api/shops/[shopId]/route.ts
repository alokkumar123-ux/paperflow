import { adminDb } from "@/lib/firebase-admin";
import { collections } from "@/lib/collections";
import { apiError, documentId, RequestError } from "@/lib/server-access";
import { onlineCheckoutEnabled } from "@/lib/print-payments";

export async function GET(_request: Request, context: { params: Promise<{ shopId: string }> }) {
  try {
    const id = documentId((await context.params).shopId);
    const shop = (await adminDb.collection(collections.shops).doc(id).get()).data();
    if (!shop) throw new RequestError(404, "Print shop not found.");
    return Response.json({
      id, name: shop.name, isOpen: shop.isOpen ?? shop.is_open ?? true,
      isBlocked: !!(shop.isBlocked || shop.is_blocked),
      rateBw: shop.rateBw ?? shop.rate_bw ?? 2,
      rateColor: shop.rateColor ?? shop.rate_color ?? 10,
      duplexDiscount: shop.duplexDiscount ?? shop.duplex_discount ?? 0.15,
      officeConversion: !!process.env.PAPERFLOW_CONVERTER_URL,
      onlineCheckout: await onlineCheckoutEnabled(id),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}
