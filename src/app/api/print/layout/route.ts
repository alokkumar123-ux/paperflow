import { adminDb } from "@/lib/firebase-admin";
import { collections } from "@/lib/collections";
import { layoutPdfResponse, layoutSourceResponse, makeLaidOutDocument } from "@/lib/laid-out-document";
import { orderFiles } from "@/lib/order-files";
import { parsePrintLayout } from "@/lib/print-layout";
import { apiError, RequestError, requireOrder } from "@/lib/server-access";

export async function POST(request: Request) {
  try {
    const { orderId, index, mode, layout: input } = await request.json();
    const { order } = await requireOrder(request, orderId);
    const files = orderFiles(order);
    const file = Number.isInteger(index) ? files[index] : undefined;
    if (!file?.path || order.status === "completed") throw new RequestError(404, "File is unavailable.");
    if (mode === "source") return await layoutSourceResponse(file, order.shopId);
    const layout = parsePrintLayout(input);
    if (!layout) throw new RequestError(400, "Check the paper size and page layout.");
    return layoutPdfResponse(await makeLaidOutDocument(files, order.shopId, layout, mode !== "full", index));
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
    const slot = Number(input);
    const attempt = (await adminDb.collection(collections.printAttempts).doc(id).get()).data();
    const layout = parsePrintLayout(attempt?.layout);
    if (!layout || !attempt || attempt.layoutToken !== token || attempt.state !== "active" ||
        attempt.expiresAt.toMillis() <= Date.now() || slot >= attempt.signed) {
      throw new RequestError(404, "Print file expired or unavailable.");
    }
    const order = (await adminDb.collection(collections.orders).doc(attempt.orderId).get()).data();
    const index = attempt.fileIndices ? attempt.fileIndices[slot] : slot;
    const files = order ? orderFiles(order) : [];
    const file = files[index];
    if (!file?.path || order?.printAttempt?.id !== id || order.shopId !== attempt.shopId || order.status !== "queued") {
      throw new RequestError(404, "Print file expired or unavailable.");
    }
    return layoutPdfResponse(await makeLaidOutDocument(files, attempt.shopId, layout, false, index));
  } catch (error) { return apiError(error); }
}
