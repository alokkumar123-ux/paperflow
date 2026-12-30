import { adminDb } from "@/lib/firebase-admin";
import { collections, maxFileBytes, maxFiles, uploadRoot } from "@/lib/collections";
import { apiError, documentId, RequestError, requireUser } from "@/lib/server-access";
import { shopObject } from "@/lib/order-files";
import { writePrintOrder, type PrintOrderDraft, type PrintOrderFile } from "@/lib/create-print-order";
import { selectedPrintPages } from "@/lib/order-selection";
import { PDFDocument } from "pdf-lib";
import { randomUUID } from "node:crypto";
import { layoutPrintOptions, parsePrintLayout } from "@/lib/print-layout";
import { hasPrintablePages, makeLaidOutDocument } from "@/lib/laid-out-document";
import { amountInPaise, onlineCheckoutEnabled, printPaymentRef, razorpayConfig, razorpayMode } from "@/lib/print-payments";
import { calculatePrice, getSelectedPageNumbers } from "@/lib/utils";
import { FieldValue, type DocumentReference } from "firebase-admin/firestore";

export const maxDuration = 60;

interface IncomingFile { path: string; name: string; pageRange?: string }

export async function POST(request: Request) {
  const renderedPaths: string[] = [];
  let saved = false;
  let renderShopId = "";
  let committing: DocumentReference | undefined;
  let finalOrderRef: DocumentReference | undefined;
  try {
    const user = await requireUser(request);
    const body = await request.json();
    const shopId = documentId(body.shopId);
    renderShopId = shopId;
    const submissionId = documentId(body.submissionId);
    const copies = Number(body.copies);
    const { color, sides } = body;
    const layout = body.layout == null ? null : parsePrintLayout(body.layout);
    if (body.layout != null && !layout) throw new RequestError(400, "Check your print layout and try again.");
    const online = await onlineCheckoutEnabled(shopId);
    if (body.online === true && !online) throw new RequestError(409, "Online payment is unavailable. Reload the shop page.");
    if (!Number.isInteger(copies) || copies < 1 || copies > 100 ||
        !["bw", "color"].includes(color) || !["single", "duplex"].includes(sides) ||
        !Array.isArray(body.files) || body.files.length < 1 || body.files.length > maxFiles) {
      throw new RequestError(400, "Check the files and print settings.");
    }

    const orderRef = adminDb.collection(collections.orders).doc(`${user.uid}_${submissionId}`);
    finalOrderRef = orderRef;
    const shopRef = adminDb.collection(collections.shops).doc(shopId);
    const draftRef = printPaymentRef(orderRef.id);
    const existing = (await orderRef.get()).data();
    if (existing) {
      if (existing.shopId !== shopId) throw new RequestError(409, "This submission was already used.");
      return Response.json({ orderId: orderRef.id, ticketNumber: existing.ticketNumber, amount: existing.amount, paymentMode: existing.paymentMode });
    }
    const draft = (await draftRef.get()).get("draft");
    if (draft?.shopId === shopId) return Response.json({ orderId: orderRef.id, amount: draft.price.total, paymentMode: "online", pendingPayment: true });
    if (draft) throw new RequestError(409, "This submission was already used.");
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
    let printFiles = files;
    if (layout) {
      if (Object.keys(layout.backgroundMasks ?? {}).some((index) => files[Number(index)]?.format !== "image")) {
        throw new RequestError(400, "Background removal is available for photos.");
      }
      const selectedCounts = files.map((file, index) => getSelectedPageNumbers(file.pageRange, file.totalPages)
        .filter((page) => !layout.edits?.[index]?.[page]?.removed).length);
      if (selectedCounts.reduce((total, count) => total + count, 0) > 500) {
        throw new RequestError(422, "Split an edited layout of more than 500 pages into smaller orders.");
      }
      printFiles = [];
      const renderId = randomUUID();
      for (const [index, file] of files.entries()) {
        if (!await hasPrintablePages(file, shopId, layout, index)) continue;
        const bytes = await makeLaidOutDocument(files, shopId, layout, false, index);
        if (bytes.length > maxFileBytes) throw new RequestError(422, "The edited file exceeds 20 MB. Print fewer pages in one order.");
        const path = prefix + "prepared/" + renderId + "/" + index + ".pdf";
        renderedPaths.push(path);
        await shopObject(path, shopId).save(Buffer.from(bytes), {
          resumable: false, metadata: { contentType: "application/pdf", cacheControl: "private, no-store" },
        });
        const pageCount = selectedCounts[index];
        printFiles.push({ name: file.name.replace(/\.[^.]+$/, "") + ".pdf", path, format: "pdf", size: bytes.length,
          pageCount, totalPages: pageCount, pageRange: "" });
      }
      if (!printFiles.length) throw new RequestError(422, "Keep at least one page in your print layout.");
    }

    const counter = adminDb.collection(collections.counters).doc(`shop_${shopId}`);
    committing = online ? draftRef : orderRef;
    const result = await adminDb.runTransaction(async (tx) => {
      const [known, pending, currentShop, sequence] = await Promise.all([tx.get(orderRef), tx.get(draftRef), tx.get(shopRef), tx.get(counter)]);
      if (known.exists) {
        if (known.get("shopId") !== shopId) throw new RequestError(409, "This submission was already used.");
        return { ticketNumber: known.get("ticketNumber"), amount: known.get("amount"), paymentMode: known.get("paymentMode"), created: false };
      }
      const existingDraft = pending.get("draft");
      if (existingDraft) {
        if (existingDraft.shopId !== shopId) throw new RequestError(409, "This submission was already used.");
        return { amount: existingDraft.price.total, paymentMode: "online", pendingPayment: true, created: false };
      }
      const shop = currentShop.data();
      if (!shop || shop.isBlocked || shop.is_blocked || !(shop.isOpen ?? shop.is_open ?? true)) {
        throw new RequestError(409, "This print shop is currently closed.");
      }
      const totalPages = printFiles.reduce((total, file) => total + file.pageCount, 0);
      const price = calculatePrice(shop.rateBw ?? shop.rate_bw ?? 2, shop.rateColor ?? shop.rate_color ?? 10,
        shop.duplexDiscount ?? 0.15, color, sides, totalPages, copies);
      const amount = amountInPaise(price.total);
      if (online && (!Number.isSafeInteger(amount) || amount < 100)) {
        throw new RequestError(422, "Online payments require a total of at least ₹1.");
      }
      const order: PrintOrderDraft = {
        shopId, customerUid: user.uid, files: printFiles, copies, color, sides,
        ...(online && { paymentMode: "online" }),
        ...(layout && { printPaper: layoutPrintOptions(layout), sourcePaths: files.map((file) => file.path) }),
        notes: typeof body.notes === "string" ? body.notes.trim().slice(0, 500) : "",
      };
      if (online) {
        tx.create(draftRef, { shopId, amount, providerMode: razorpayMode(razorpayConfig()!.keyId), draft: { ...order, price: { ...price, total: amount / 100 } }, createdAt: FieldValue.serverTimestamp() });
        return { amount: amount / 100, paymentMode: "online", pendingPayment: true, created: true };
      }
      const ticket = writePrintOrder(tx, orderRef, counter, sequence.get("current"), shop, order);
      return { ...ticket, created: true };
    });
    saved = result.created;
    committing = undefined;
    return Response.json({ orderId: orderRef.id, ticketNumber: result.ticketNumber, amount: result.amount, paymentMode: result.paymentMode, pendingPayment: result.pendingPayment });
  } catch (error) { return apiError(error); }
  finally {
    if (!saved && renderedPaths.length) {
      // A network error after Firestore commits must not remove the paid order's files.
      const committed = committing && await committing.get().catch(() => null);
      const finalOrder = committing && finalOrderRef && committing.path !== finalOrderRef.path
        ? await finalOrderRef.get().catch(() => null) : undefined;
      const committedFiles: PrintOrderFile[] | undefined = committed?.get("files") ?? committed?.get("draft.files") ?? finalOrder?.get("files");
      if (committed !== null && finalOrder !== null && !committedFiles?.some((file) => renderedPaths.includes(file.path))) {
        await Promise.allSettled(renderedPaths.map((path) => shopObject(path, renderShopId).delete({ ignoreNotFound: true })));
      }
    }
  }
}
