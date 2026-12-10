import { adminDb } from "@/lib/firebase-admin";
import { collections, maxFileBytes, maxFiles, uploadRoot } from "@/lib/collections";
import { apiError, documentId, RequestError, requireUser } from "@/lib/server-access";
import { shopObject } from "@/lib/order-files";
import { calculatePrice, formatSelectedPagesToRange, getSelectedPageNumbers } from "@/lib/utils";
import { FieldValue } from "firebase-admin/firestore";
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
    const files: { name: string; path: string; size: number; format: "pdf" | "image"; totalPages: number; pageCount: number; pageRange: string }[] = [];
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
      const requested = typeof incoming.pageRange === "string" ? incoming.pageRange.trim() : "";
      if (requested && requested !== "all" && (!/^\d+(?:\s*-\s*\d+)?(?:\s*,\s*\d+(?:\s*-\s*\d+)?)*$/.test(requested) ||
          requested.length > 2000 || (requested.match(/\d+/g) || []).some((page) => Number(page) < 1 || Number(page) > totalPages))) {
        throw new RequestError(400, `Invalid page range for ${name}.`);
      }
      const pages = getSelectedPageNumbers(requested.replace(/\s/g, ""), totalPages);
      files.push({ name, path: incoming.path, size, format, totalPages, pageCount: pages.length,
        pageRange: format === "pdf" ? formatSelectedPagesToRange(pages) : "" });
    }
    const pageCount = files.reduce((sum, file) => sum + file.pageCount, 0);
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
      const cost = calculatePrice(shop.rateBw ?? shop.rate_bw ?? 2, shop.rateColor ?? shop.rate_color ?? 10,
        shop.duplexDiscount ?? 0.15, color, sides, pageCount, copies);
      const next = (sequence.get("current") ?? 1000) + 1;
      const ticketNumber = `TX-${next}`;
      tx.set(counter, { current: next });
      tx.create(orderRef, {
        id: orderRef.id, shopId, customerUid: user.uid, ticketNumber, ticketNum: next,
        fileName: files.length === 1 ? files[0].name : `${files[0].name} (+${files.length - 1} more)`,
        files, fileSize: totalBytes, pageCount, copies, color, sides,
        notes: typeof body.notes === "string" ? body.notes.trim().slice(0, 500) : "",
        amount: cost.total, subtotal: cost.subtotal, discountTotal: cost.discountTotal,
        paymentStatus: "unpaid", status: "queued",
        createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
      });
      return { ticketNumber, amount: cost.total };
    });
    return Response.json({ orderId: orderRef.id, ...result });
  } catch (error) { return apiError(error); }
}
