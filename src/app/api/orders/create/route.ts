import { adminDb } from "@/lib/firebase-admin";
import { collections, maxFileBytes, maxFiles, uploadRoot } from "@/lib/collections";
import { apiError, documentId, RequestError, requireUser } from "@/lib/server-access";
import { shopObject } from "@/lib/order-files";
import { writePrintOrder, type PrintOrderFile } from "@/lib/create-print-order";
import { selectedPrintPages } from "@/lib/order-selection";
import { PDFDocument } from "pdf-lib";

interface IncomingFile { path: string; name: string; pageRange?: string }

export async function POST(request: Request) {
  try {
    const user = await requireUser(request);
    const body = await request.json();
    const shopId = documentId(body.shopId);
    const submissionId = documentId(body.submissionId);
    const copies = Number(body.copies);
    const { color, sides } = body;
    if (!Number.isInteger(copies) || copies < 1 || copies > 100 ||
        !["bw", "color"].includes(color) || !["single", "duplex"].includes(sides) ||
        !Array.isArray(body.files) || body.files.length < 1 || body.files.length > maxFiles) {
      throw new RequestError(400, "Check the files and print settings.");
    }

    const orderRef = adminDb.collection(collections.orders).doc(`${user.uid}_${submissionId}`);
    const shopRef = adminDb.collection(collections.shops).doc(shopId);
    const existing = (await orderRef.get()).data();
    if (existing) {
      if (existing.shopId !== shopId) throw new RequestError(409, "This submission was already used.");
      return Response.json({ orderId: orderRef.id, ticketNumber: existing.ticketNumber, amount: existing.amount });
    }
    const shop = (await shopRef.get()).data();
    if (!shop || shop.isBlocked || shop.is_blocked || !(shop.isOpen ?? shop.is_open ?? true)) {
      throw new RequestError(409, "This print shop is currently closed.");
    }

    const prefix = `${uploadRoot}/${shopId}/${user.uid}/${submissionId}/`;
    const paths = new Set<string>();
    const files: PrintOrderFile[] = [];
    let totalBytes = 0;
    for (const incoming of body.files as IncomingFile[]) {
      if (typeof incoming?.path !== "string" || !incoming.path.startsWith(prefix) ||
          incoming.path.slice(prefix.length).includes("/") || paths.has(incoming.path)) {
        throw new RequestError(400, "Invalid or repeated uploaded file.");
      }
      paths.add(incoming.path);
      const object = shopObject(incoming.path, shopId);
      const [metadata] = await object.getMetadata().catch(() => { throw new RequestError(400, "An upload could not be found."); });
      const size = Number(metadata.size);
      totalBytes += size;
      if (!Number.isInteger(size) || size < 1 || size > maxFileBytes || totalBytes > 50 * 1024 * 1024) {
        throw new RequestError(400, "Use files under 20 MB and keep each order under 50 MB.");
      }
      const name = typeof incoming.name === "string" ? incoming.name.trim().slice(0, 180) : "";
      if (!name) throw new RequestError(400, "An uploaded file is missing its name.");
      const format = metadata.contentType === "application/pdf" ? "pdf" : "image";
      let totalPages = 1;
      if (format === "pdf") {
        try {
          const [bytes] = await object.download();
          totalPages = (await PDFDocument.load(bytes, { updateMetadata: false })).getPageCount();
        } catch {
          throw new RequestError(400, `Could not open ${name}. Use an unencrypted PDF.`);
        }
      } else {
        const [header] = await object.download({ start: 0, end: Math.min(size - 1, 11) });
        const png = header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
        const jpeg = header[0] === 255 && header[1] === 216 && header[2] === 255;
        if (!(metadata.contentType === "image/png" && png) && !(metadata.contentType === "image/jpeg" && jpeg)) {
          throw new RequestError(400, "Upload PDFs, PNGs, or JPEGs.");
        }
      }
      if (totalPages < 1 || totalPages > 1000) throw new RequestError(400, "Use documents with 1–1,000 pages.");
      const selection = selectedPrintPages(incoming.pageRange, totalPages);
      if (!selection) throw new RequestError(400, `Invalid page range for ${name}.`);
      files.push({ name, path: incoming.path, size, format, totalPages, pageCount: selection.pageCount,
        pageRange: format === "pdf" ? selection.pageRange : "" });
    }
    const counter = adminDb.collection(collections.counters).doc(`shop_${shopId}`);
    const result = await adminDb.runTransaction(async (tx) => {
      const [known, currentShop, sequence] = await Promise.all([tx.get(orderRef), tx.get(shopRef), tx.get(counter)]);
      if (known.exists) {
        if (known.get("shopId") !== shopId) throw new RequestError(409, "This submission was already used.");
        return { ticketNumber: known.get("ticketNumber"), amount: known.get("amount") };
      }
      const shop = currentShop.data();
      if (!shop || shop.isBlocked || shop.is_blocked || !(shop.isOpen ?? shop.is_open ?? true)) {
        throw new RequestError(409, "This print shop is currently closed.");
      }
      return writePrintOrder(tx, orderRef, counter, sequence.get("current"), shop, {
        shopId, customerUid: user.uid, files, copies, color, sides,
        notes: typeof body.notes === "string" ? body.notes.trim().slice(0, 500) : "",
      });
    });
    return Response.json({ orderId: orderRef.id, ...result });
  } catch (error) { return apiError(error); }
}
