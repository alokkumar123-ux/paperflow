import { randomBytes, randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { collections } from "@/lib/collections";
import { adminDb } from "@/lib/firebase-admin";
import { orderFiles, signedFile } from "@/lib/order-files";
import { apiError, RequestError, requireOrder } from "@/lib/server-access";
import type { PrintDocument, PrintOptions } from "@/lib/print-options";
import { layoutPrintOptions, parsePrintLayout } from "@/lib/print-layout";
import { hasPrintablePages } from "@/lib/laid-out-document";

const duration = 5 * 60_000;

export async function POST(request: Request) {
  try {
    const { orderId, printer, confirmRetry, colorType, automatic, remoteRequestId, transport, layout: input } = await request.json();
    if (transport !== undefined && transport !== "ipp") throw new RequestError(400, "Invalid print transport.");
    const layout = input == null ? null : parsePrintLayout(input);
    if (input != null && !layout) throw new RequestError(400, "Check the paper size and page layout.");
    if (colorType !== undefined && colorType !== "grayscale" && colorType !== "color") {
      throw new RequestError(400, "Choose Black & white or Color.");
    }
    const { ref, order, user } = await requireOrder(request, orderId);
    if ((order.paymentMode === "online" || automatic === true) && order.paymentStatus !== "paid_online") {
      throw new RequestError(409, "Payment must be captured before printing.");
    }
    if (order.paymentMode === "online" && (input != null || colorType !== undefined)) {
      throw new RequestError(409, "Use the settings the customer paid for.");
    }
    if (automatic === true && (order.paymentMode !== "online" || order.printAttempt)) {
      throw new RequestError(409, "This order is unavailable for automatic printing.");
    }
    if (typeof printer !== "string" || !printer.trim() || printer.length > 255) {
      throw new RequestError(400, "Choose an installed printer.");
    }
    if (order.status !== "queued") throw new RequestError(409, "This order is no longer queued.");
    const id = randomUUID();
    const expiresAt = Date.now() + duration;
    const attemptRef = adminDb.collection(collections.printAttempts).doc(id);
    const options: PrintOptions = {
      copies: Number(order.copies),
      colorType: colorType ?? (order.color === "color" ? "color" : "grayscale"),
      duplex: order.sides === "duplex" ? "long-edge" : "one-sided",
      jobName: `PaperFlow ${String(order.ticketNumber).slice(0, 50)} ${id.slice(0, 8)}`,
      ...(layout ? layoutPrintOptions(layout) : order.printPaper ?? {}),
    };
    if (!Number.isInteger(options.copies) || options.copies < 1 || options.copies > 100) {
      throw new RequestError(409, "This order has an invalid copy count.");
    }
    const files = orderFiles(order);
    if (!files.length || files.some((file) => !file.format || !file.path)) {
      throw new RequestError(409, "This order contains a file that needs to be uploaded as PDF, PNG or JPEG.");
    }
    if (Object.keys(layout?.backgroundMasks ?? {}).some((index) => files[Number(index)]?.format !== "image")) {
      throw new RequestError(400, "Background removal is available for photos.");
    }
    const included = await Promise.all(files.map((file, index) => layout ? hasPrintablePages(file, order.shopId, layout, index) : true));
    const fileIndices = files.map((_, index) => index).filter((index) => included[index]);
    if (!fileIndices.length) throw new RequestError(422, "Restore at least one page before printing.");
    const layoutToken = layout ? randomBytes(32).toString("hex") : null;
    const data = await Promise.all(fileIndices.map(async (index, slot): Promise<PrintDocument> => {
      const file = files[index];
      if (layoutToken) {
        const url = new URL("/api/print/layout", request.url);
        url.search = new URLSearchParams({ attempt: id, token: layoutToken, file: String(slot) }).toString();
        return { type: "pixel", format: "pdf", flavor: "file", data: url.href };
      }
      return {
        type: "pixel", format: file.format!, flavor: "file",
        data: await signedFile(file.path, order.shopId, expiresAt),
        ...(file.format === "pdf" && file.pageRange ? { options: { pageRanges: file.pageRange } } : {}),
      };
    }));

    await adminDb.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data();
      if (current?.status !== "queued") throw new RequestError(409, "This order is no longer queued.");
      if (remoteRequestId !== undefined && (transport || current.remotePrint?.id !== remoteRequestId)) throw new RequestError(409, "Remote request has changed.");
      if (current.remotePrint && !remoteRequestId) throw new RequestError(409, "This order is waiting for the shop computer.");
      if ((current.paymentMode === "online" || automatic === true) && current.paymentStatus !== "paid_online") {
        throw new RequestError(409, "Payment must be captured before printing.");
      }
      if (automatic === true) {
        if (current.printAttempt) throw new RequestError(409, "This order already has a print attempt.");
        const shop = (await tx.get(adminDb.collection(collections.shops).doc(order.shopId))).data();
        if (!shop || shop.isBlocked || shop.is_blocked || !(shop.isOpen ?? shop.is_open ?? true)) {
          throw new RequestError(409, "Open the shop to resume automatic printing.");
        }
      }
      if (current.printAttempt?.state === "active" && current.printAttempt.expiresAt > Date.now()) {
        throw new RequestError(409, "This order already has a print attempt in progress.");
      }
      if (current.printAttempt && current.printAttempt.state !== "failed" && confirmRetry !== true) {
        throw new RequestError(409, "Check the Windows printer queue, then confirm a reprint.");
      }
      tx.create(attemptRef, {
        orderId, uid: user.uid, shopId: order.shopId, printer, options, data,
        ...(layout ? { layout, layoutToken, fileIndices } : {}),
        ...(transport === "ipp" ? { transport, fileIndices } : {}), signed: 0, state: "active", expiresAt: new Date(expiresAt), createdAt: FieldValue.serverTimestamp(),
      });
      tx.update(ref, { ...(remoteRequestId ? { remotePrint: FieldValue.delete() } : {}), printAttempt: { id, state: "active", expiresAt }, updatedAt: FieldValue.serverTimestamp() });
    });
    return Response.json({ id, options, data }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}

export async function PATCH(request: Request) {
  try {
    const { orderId, attemptId, submitted, acknowledgement } = await request.json();
    const { ref, user } = await requireOrder(request, orderId);
    if (typeof attemptId !== "string" || !/^[0-9a-f-]{36}$/.test(attemptId) || !Number.isInteger(submitted) || submitted < 0) {
      throw new RequestError(400, "Invalid print result.");
    }
    const attempt = adminDb.collection(collections.printAttempts).doc(attemptId);
    const state = await adminDb.runTransaction(async (tx) => {
      const [orderSnap, attemptSnap] = await Promise.all([tx.get(ref), tx.get(attempt)]);
      const current = orderSnap.data();
      const job = attemptSnap.data();
      if (!job || job.uid !== user.uid || job.orderId !== orderId || current?.printAttempt?.id !== attemptId) {
        throw new RequestError(409, "Print attempt no longer matches this order.");
      }
      if (job.state !== "active") return job.state;
      if (submitted > job.signed || submitted > job.data.length) throw new RequestError(400, "Invalid print result.");
      const state = acknowledgement === "sent" && submitted === job.data.length ? "sent" :
        job.signed > 0 ? "unknown" : "failed";
      tx.update(attempt, { state, submitted, finishedAt: FieldValue.serverTimestamp(),
        data: FieldValue.delete(), layoutToken: FieldValue.delete(),
        ...(job.layout?.backgroundMasks && {
          "layout.backgroundMasks": FieldValue.delete(), "layout.photoBackgrounds": FieldValue.delete(),
        }),
      });
      tx.update(ref, {
        printAttempt: { id: attemptId, state, submitted, expiresAt: current.printAttempt.expiresAt },
        ...(state === "sent" ? { status: "printing" } : {}), updatedAt: FieldValue.serverTimestamp(),
      });
      return state;
    });
    return Response.json({ state });
  } catch (error) { return apiError(error); }
}
