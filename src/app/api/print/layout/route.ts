import { adminDb } from "@/lib/firebase-admin";
import { collections } from "@/lib/collections";
import { layoutPdfResponse, makeLaidOutDocument } from "@/lib/laid-out-document";
import { orderFiles } from "@/lib/order-files";
import { parsePrintLayout } from "@/lib/print-layout";
import { apiError, RequestError, requireOrder } from "@/lib/server-access";

export async function POST(request: Request) {
  try {
    const { orderId, index, layout: input } = await request.json();
    const layout = parsePrintLayout(input);
    if (!layout) throw new RequestError(400, "Check the paper size and trim percentages.");
    const { order } = await requireOrder(request, orderId);
    const file = Number.isInteger(index) ? orderFiles(order)[index] : undefined;
    if (!file?.path || order.status === "completed") throw new RequestError(404, "File is unavailable.");
    return layoutPdfResponse(await makeLaidOutDocument(file, order.shopId, layout, true));
  } catch (error) { return apiError(error); }
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("attempt") || "";
    const token = searchParams.get("token") || "";
    const input = searchParams.get("file") || "";
    if (!/^[0-9a-f-]{36}$/.test(id) || !/^[0-9a-f]{64}$/.test(token) || !/^\d{1,2}$/.test(input)) {
      throw new RequestError(404, "Print file expired or unavailable.");
    }
    const index = Number(input);
    const attempt = (await adminDb.collection(collections.printAttempts).doc(id).get()).data();
    const layout = parsePrintLayout(attempt?.layout);
    if (!layout || !attempt || attempt.layoutToken !== token || attempt.state !== "active" ||
        attempt.expiresAt.toMillis() <= Date.now() || index >= attempt.signed) {
      throw new RequestError(404, "Print file expired or unavailable.");
    }
    const order = (await adminDb.collection(collections.orders).doc(attempt.orderId).get()).data();
    const file = order && orderFiles(order)[index];
    if (!file?.path || order?.printAttempt?.id !== id || order.shopId !== attempt.shopId || order.status !== "queued") {
      throw new RequestError(404, "Print file expired or unavailable.");
    }
    return layoutPdfResponse(await makeLaidOutDocument(file, attempt.shopId, layout));
  } catch (error) { return apiError(error); }
}
