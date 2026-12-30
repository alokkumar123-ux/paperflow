import { PDFDocument } from "pdf-lib";
import { adminDb } from "@/lib/firebase-admin";
import { collections } from "@/lib/collections";
import { orderFiles, shopObject } from "@/lib/order-files";
import { apiError, documentId, requireOrder, RequestError } from "@/lib/server-access";
import { initialPrintLayout, parsePrintLayout } from "@/lib/print-layout";
import { layoutPdfResponse, makeLaidOutDocument } from "@/lib/laid-out-document";
import { getSelectedPageNumbers } from "@/lib/utils";

export async function POST(request: Request) {
  try {
    const { orderId, attemptId, slot } = await request.json();
    const { ref, order, user } = await requireOrder(request, orderId);
    const attemptRef = adminDb.collection(collections.printAttempts).doc(documentId(attemptId));
    const attempt = (await attemptRef.get()).data();
    const valid = (job: typeof attempt) => job && job.transport === "ipp" && job.uid === user.uid && job.orderId === orderId && job.state === "active" && job.expiresAt.toMillis() > Date.now() && Number.isInteger(slot) && slot === job.signed && slot < job.data.length;
    if (!valid(attempt) || !attempt || order.status !== "queued" || order.printAttempt?.id !== attemptId) throw new RequestError(409, "This print attempt is no longer available.");
    const index = attempt.fileIndices[slot];
    const files = orderFiles(order);
    const file = files[index];
    if (!file?.path || !file.format) throw new RequestError(404, "File is unavailable.");
    let bytes: Uint8Array;
    const layout = parsePrintLayout(attempt.layout);
    if (layout || file.format === "image") {
      bytes = await makeLaidOutDocument(files, order.shopId, layout ?? initialPrintLayout, false, index);
    } else {
      const [source] = await shopObject(file.path, order.shopId).download();
      if (!file.pageRange) bytes = source;
      else {
        const original = await PDFDocument.load(source, { updateMetadata: false });
        const pdf = await PDFDocument.create();
        const pages = getSelectedPageNumbers(file.pageRange, original.getPageCount()).map((page) => page - 1);
        for (const page of await pdf.copyPages(original, pages)) pdf.addPage(page);
        bytes = await pdf.save();
      }
    }
    await adminDb.runTransaction(async (tx) => {
      const [currentAttempt, currentOrder] = await Promise.all([tx.get(attemptRef), tx.get(ref)]);
      if (!valid(currentAttempt.data()) || currentOrder.get("printAttempt.id") !== attemptId || currentOrder.get("status") !== "queued") throw new RequestError(409, "This print attempt has changed.");
      tx.update(attemptRef, { signed: slot + 1 });
    });
    return layoutPdfResponse(bytes);
  } catch (error) { return apiError(error); }
}
