import { FieldValue } from "firebase-admin/firestore";
import { apiError, RequestError, requireOrder } from "@/lib/server-access";
import { orderFiles, shopObject } from "@/lib/order-files";

export async function POST(request: Request) {
  try {
    const { orderId } = await request.json();
    const { order, ref } = await requireOrder(request, orderId);
    if (order.status === "completed") return Response.json({ success: true });
    if (order.status !== "ready") throw new RequestError(409, "Mark the order ready before delivering it.");
    const paths = [...new Set([...orderFiles(order).map((file) => file.path), ...(order.sourcePaths ?? [])].filter(Boolean))];
    for (const path of paths) await shopObject(path, order.shopId).delete({ ignoreNotFound: true });
    await ref.update({
      status: "completed", filePath: FieldValue.delete(), fileDownloadUrl: FieldValue.delete(), sourcePaths: FieldValue.delete(),
      files: orderFiles(order).map(({ name, size, pageCount, totalPages, pageRange }) => ({
        name, pageRange, ...(size === undefined ? {} : { size }),
        ...(pageCount === undefined ? {} : { pageCount }), ...(totalPages === undefined ? {} : { totalPages }),
      })),
      updatedAt: FieldValue.serverTimestamp(), completedAt: FieldValue.serverTimestamp(),
    });
    return Response.json({ success: true });
  } catch (error) { return apiError(error); }
}
