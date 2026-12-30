import { FieldValue, type DocumentData, type DocumentReference, type Transaction } from "firebase-admin/firestore";
import { calculatePrice } from "@/lib/utils";
import type { PrintOptions } from "@/lib/print-options";

export interface PrintOrderFile {
  name: string;
  path: string;
  size: number;
  format: "pdf" | "image";
  totalPages: number;
  pageCount: number;
  pageRange: string;
}

export type PrintOrderDraft = {
    shopId: string; customerUid: string; copies: number; color: "bw" | "color";
    sides: "single" | "duplex"; files: PrintOrderFile[]; notes: string; source?: "whatsapp";
    paymentMode?: "online"; sourcePaths?: string[];
    printPaper?: Pick<PrintOptions, "size" | "units" | "orientation" | "scaleContent">;
};

export function writePrintOrder(tx: Transaction, orderRef: DocumentReference, counter: DocumentReference,
  current: number | undefined, shop: DocumentData, order: PrintOrderDraft,
  capturedPrice?: { subtotal: number; discountTotal: number; total: number }) {
  const { files, copies, color, sides } = order;
  const pageCount = files.reduce((sum, file) => sum + file.pageCount, 0);
  const price = capturedPrice ?? calculatePrice(shop.rateBw ?? shop.rate_bw ?? 2, shop.rateColor ?? shop.rate_color ?? 10,
    shop.duplexDiscount ?? 0.15, color, sides, pageCount, copies);
  const amount = order.paymentMode === "online" ? Math.round(price.total * 100) / 100 : price.total;
  const next = (current ?? 1000) + 1;
  const ticketNumber = `TX-${next}`;
  tx.set(counter, { current: next });
  tx.create(orderRef, {
    ...order, id: orderRef.id, ticketNumber, ticketNum: next, pageCount,
    fileName: files.length === 1 ? files[0].name : `${files[0].name} (+${files.length - 1} more)`,
    fileSize: files.reduce((sum, file) => sum + file.size, 0),
    amount, subtotal: price.subtotal, discountTotal: price.discountTotal,
    paymentStatus: capturedPrice ? "paid_online" : "unpaid", status: "queued",
    ...(capturedPrice && { paidAt: FieldValue.serverTimestamp() }),
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  });
  return { ticketNumber, amount };
}
