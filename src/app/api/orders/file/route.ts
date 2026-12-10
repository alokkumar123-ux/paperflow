import { apiError, RequestError, requireOrder } from "@/lib/server-access";
import { orderFiles, signedFile } from "@/lib/order-files";

export async function POST(request: Request) {
  try {
    const { orderId, index } = await request.json();
    const { order } = await requireOrder(request, orderId);
    const file = Number.isInteger(index) && orderFiles(order)[index];
    if (!file || !file.path || order.status === "completed") throw new RequestError(404, "File is unavailable.");
    const url = await signedFile(file.path, order.shopId, Date.now() + 2 * 60_000, file.name);
    return Response.json({ url }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}
