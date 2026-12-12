import { Readable } from "node:stream";
import { PDFDocument, clip, concatTransformationMatrix, degrees, endPath, popGraphicsState, pushGraphicsState, rectangle, type PDFPage } from "pdf-lib";
import { maxFileBytes } from "@/lib/collections";
import { orderFiles, shopObject } from "@/lib/order-files";
import { centredFrame, fullPage, margin, paperGeometry, rotatedPage, type PageEdit, type PageRect, type PrintLayout } from "@/lib/print-layout";
import { RequestError } from "@/lib/server-access";
import { getSelectedPageNumbers } from "@/lib/utils";

type OrderFile = ReturnType<typeof orderFiles>[number];
type Box = { x: number; y: number; width: number; height: number };
function placedOnSheet(sourceWidth: number, sourceHeight: number, sheet: PDFPage, layout: PrintLayout, custom?: PageRect) {
  const frame = custom ?? centredFrame(sourceWidth, sourceHeight, layout);
  if (!frame) throw new RequestError(422, "Actual size would clip this page. Choose Fit and center or a larger sheet.");
  const width = sheet.getWidth() - 2 * margin, height = sheet.getHeight() - 2 * margin;
  return {
    x: margin + frame.x * width, y: margin + (1 - frame.y - frame.height) * height,
    width: frame.width * width, height: frame.height * height,
  };
}

function placePage(sheet: PDFPage, width: number, height: number, layout: PrintLayout, edit?: PageEdit) {
  if (!edit?.rotation) return placedOnSheet(width, height, sheet, layout, edit?.frame);
  const bounds = rotatedPage(width, height, edit.rotation);
  const placement = placedOnSheet(bounds.width, bounds.height, sheet, layout, edit.frame);
  const scaleX = placement.width / bounds.width, scaleY = placement.height / bounds.height;
  // PDF coordinates run upward. Reverse the sine terms to match the browser's clockwise rotation.
  sheet.pushOperators(pushGraphicsState(), concatTransformationMatrix(
    scaleX * bounds.cos, -scaleY * bounds.sin, scaleX * bounds.sin, scaleY * bounds.cos,
    placement.x + placement.width / 2, placement.y + placement.height / 2,
  ));
  return { x: -width / 2, y: -height / 2, width, height };
}

function cropBox(box: Box, region: PageRect, rotation: number) {
  let { x: left, y: top } = region;
  let right = 1 - left - region.width, bottom = 1 - top - region.height;
  switch (rotation) {
    case 90: [left, top, right, bottom] = [top, right, bottom, left]; break;
    case 180: [left, top, right, bottom] = [right, bottom, left, top]; break;
    case 270: [left, top, right, bottom] = [bottom, left, top, right]; break;
  }
  return {
    left: box.x + box.width * left,
    bottom: box.y + box.height * bottom,
    right: box.x + box.width * (1 - right),
    top: box.y + box.height * (1 - top),
  };
}

async function checkedSource(file: OrderFile, shopId: string) {
  if (!file.path || !file.format) throw new RequestError(422, "Choose a PDF, PNG, or JPEG for print layout.");
  if ((file.size ?? 0) > maxFileBytes) throw new RequestError(422, "Print layout supports files up to 20 MB.");
  const original = shopObject(file.path, shopId);
  const [metadata] = await original.getMetadata();
  const size = Number(metadata.size);
  if (!Number.isFinite(size) || size < 1 || size > maxFileBytes) {
    throw new RequestError(422, "Print layout supports files up to 20 MB.");
  }
  return { original, format: file.format };
}

export async function layoutSourceResponse(file: OrderFile, shopId: string) {
  const { original, format } = await checkedSource(file, shopId);
  const stream = Readable.toWeb(original.createReadStream()) as ReadableStream<Uint8Array>;
  return new Response(stream, {
    headers: {
      "Content-Type": format === "pdf" ? "application/pdf" : "application/octet-stream",
      "Cache-Control": "private, no-store",
      "X-PaperFlow-Page-Range": encodeURIComponent(file.pageRange),
    },
  });
}

export async function hasPrintablePages(file: OrderFile, shopId: string, layout: PrintLayout, index: number) {
  const edits = layout.edits?.[index];
  if (!edits || !Object.values(edits).some((edit) => edit.removed)) return true;
  if (file.format === "image") return !edits[1]?.removed;

  let total = file.totalPages;
  if (!total) {
    const { original } = await checkedSource(file, shopId);
    const [bytes] = await original.download();
    try {
      total = (await PDFDocument.load(bytes, { updateMetadata: false })).getPageCount();
    } catch {
      throw new RequestError(422, "PaperFlow could not read the PDF's page count.");
    }
  }
  return getSelectedPageNumbers(file.pageRange, total).some((page) => !edits[page]?.removed);
}

export async function makeLaidOutDocument(file: OrderFile, shopId: string, layout: PrintLayout, preview = false, index = 0) {
  const { original, format } = await checkedSource(file, shopId);
  const [bytes] = await original.download();
  return renderPrintLayout(bytes, format, file.pageRange, layout, preview, index);
}

export async function renderPrintLayout(
  bytes: Uint8Array, format: "pdf" | "image", pageRange: string, layout: PrintLayout, preview = false, index = 0,
) {
  const output = await PDFDocument.create();
  const { width, height } = paperGeometry(layout);
  const addSheet = () => output.addPage([width, height]);
  const edits = layout.edits?.[index];
  const trim = layout.trim;
  const baseCrop = trim
    ? { x: trim.left / 100, y: trim.top / 100, width: (100 - trim.left - trim.right) / 100, height: (100 - trim.top - trim.bottom) / 100 }
    : fullPage;

  if (format === "pdf") {
    let source: PDFDocument;
    try {
      source = await PDFDocument.load(bytes, { updateMetadata: false });
      const form = source.getForm();
      if (form.getFields().length) form.flatten({ updateFieldAppearances: false });
    } catch {
      throw new RequestError(422, "PaperFlow could not lay out this PDF. Try printing with the original layout.");
    }
    const total = source.getPageCount();
    if (!total) throw new RequestError(422, "This PDF has no pages.");
    const selected = getSelectedPageNumbers(pageRange, total).filter((number) => !edits?.[number]?.removed);
    if (!selected.length) throw new RequestError(422, "This file has no pages left to print.");
    for (const number of preview ? selected.slice(0, 1) : selected) {
      const page = source.getPage(number - 1);
      const sheet = addSheet();
      // An empty page still occupies its original position in the selected range.
      if (!page.node.Contents()) continue;
      const rotation = (page.getRotation().angle + 360) % 360;
      const media = page.getMediaBox(), visible = page.getCropBox();
      const x = Math.max(visible.x, media.x), y = Math.max(visible.y, media.y);
      const box = { x, y,
        width: Math.min(visible.x + visible.width, media.x + media.width) - x,
        height: Math.min(visible.y + visible.height, media.y + media.height) - y };
      if (box.width <= 0 || box.height <= 0) throw new RequestError(422, "This PDF has an invalid page boundary.");
      const edit = edits?.[number];
      const embedded = await output.embedPage(page, cropBox(box, edit?.crop ?? baseCrop, rotation));
      const sideways = rotation === 90 || rotation === 270;
      const placement = placePage(sheet, sideways ? embedded.height : embedded.width,
        sideways ? embedded.width : embedded.height, layout, edit);
      sheet.drawPage(embedded, {
        x: placement.x + (rotation === 180 || rotation === 270 ? placement.width : 0),
        y: placement.y + (rotation === 90 || rotation === 180 ? placement.height : 0),
        width: sideways ? placement.height : placement.width,
        height: sideways ? placement.width : placement.height,
        rotate: degrees(-rotation),
      });
      if (edit?.rotation) sheet.pushOperators(popGraphicsState());
    }
  } else {
    if (edits?.[1]?.removed) throw new RequestError(422, "This file has no pages left to print.");
    let image;
    try {
      image = bytes[0] === 255 && bytes[1] === 216 ? await output.embedJpg(bytes) : await output.embedPng(bytes);
    } catch {
      throw new RequestError(422, "Print layout supports PNG and JPEG images. Use the original layout for other formats.");
    }
    const sheet = addSheet();
    // Use 300 pixels per inch when an image is printed at actual size.
    const pointsPerPixel = 72 / 300;
    const edit = edits?.[1];
    const crop = cropBox({ x: 0, y: 0, width: image.width, height: image.height }, edit?.crop ?? baseCrop, 0);
    const sourceWidth = crop.right - crop.left, sourceHeight = crop.top - crop.bottom;
    const placed = placePage(sheet, sourceWidth * pointsPerPixel, sourceHeight * pointsPerPixel, layout, edit);
    const scaleX = placed.width / sourceWidth, scaleY = placed.height / sourceHeight;
    sheet.pushOperators(pushGraphicsState(), rectangle(placed.x, placed.y, placed.width, placed.height), clip(), endPath());
    sheet.drawImage(image, { x: placed.x - crop.left * scaleX, y: placed.y - crop.bottom * scaleY,
      width: image.width * scaleX, height: image.height * scaleY });
    sheet.pushOperators(popGraphicsState());
    if (edit?.rotation) sheet.pushOperators(popGraphicsState());
  }

  return output.save();
}

export function layoutPdfResponse(bytes: Uint8Array) {
  let offset = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) { controller.close(); return; }
      const end = Math.min(bytes.length, offset + 64 * 1024);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/pdf", "Cache-Control": "private, no-store" } });
}
