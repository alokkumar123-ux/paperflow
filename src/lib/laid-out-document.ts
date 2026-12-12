import { PDFDocument, clip, degrees, endPath, popGraphicsState, pushGraphicsState, rectangle, type PDFPage } from "pdf-lib";
import { maxFileBytes } from "@/lib/collections";
import { orderFiles, shopObject } from "@/lib/order-files";
import { paperSizes, type PrintLayout } from "@/lib/print-layout";
import { RequestError } from "@/lib/server-access";
import { getSelectedPageNumbers } from "@/lib/utils";

type OrderFile = ReturnType<typeof orderFiles>[number];
type Box = { x: number; y: number; width: number; height: number };
const pointsPerMillimetre = 72 / 25.4;
const margin = 8 * pointsPerMillimetre;

function centred(sourceWidth: number, sourceHeight: number, target: PDFPage, scale: PrintLayout["scale"]) {
  const { width: paperWidth, height: paperHeight } = target.getSize();
  const fit = Math.min((paperWidth - 2 * margin) / sourceWidth, (paperHeight - 2 * margin) / sourceHeight);
  if (scale === "actual" && fit < 0.999) {
    throw new RequestError(422, "Actual size would clip this page. Choose Fit to paper or a larger sheet.");
  }
  const ratio = scale === "fit" ? fit : 1;
  const width = sourceWidth * ratio, height = sourceHeight * ratio;
  return { width, height, x: (paperWidth - width) / 2, y: (paperHeight - height) / 2 };
}

function cropBox(box: Box, trim: PrintLayout["trim"], rotation: number) {
  let { left, top, right, bottom } = trim;
  switch (rotation) {
    case 90: [left, top, right, bottom] = [top, right, bottom, left]; break;
    case 180: [left, top, right, bottom] = [right, bottom, left, top]; break;
    case 270: [left, top, right, bottom] = [bottom, left, top, right]; break;
  }
  return {
    left: box.x + box.width * left / 100,
    bottom: box.y + box.height * bottom / 100,
    right: box.x + box.width * (1 - right / 100),
    top: box.y + box.height * (1 - top / 100),
  };
}

export async function makeLaidOutDocument(file: OrderFile, shopId: string, layout: PrintLayout, preview = false) {
  if (!file.path || !file.format) throw new RequestError(422, "Choose a PDF, PNG, or JPEG for print layout.");
  if ((file.size ?? 0) > maxFileBytes) throw new RequestError(422, "Print layout supports files up to 20 MB.");
  const original = shopObject(file.path, shopId);
  const [metadata] = await original.getMetadata();
  const size = Number(metadata.size);
  if (!Number.isFinite(size) || size < 1 || size > maxFileBytes) {
    throw new RequestError(422, "Print layout supports files up to 20 MB.");
  }
  const [bytes] = await original.download();
  return renderPrintLayout(bytes, file.format, file.pageRange, layout, preview);
}

export async function renderPrintLayout(
  bytes: Uint8Array, format: "pdf" | "image", pageRange: string, layout: PrintLayout, preview = false,
) {
  const output = await PDFDocument.create();
  const paper = paperSizes[layout.paper];
  const width = paper.width * pointsPerMillimetre, height = paper.height * pointsPerMillimetre;
  const addSheet = () => output.addPage(layout.orientation === "landscape" ? [height, width] : [width, height]);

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
    const selected = getSelectedPageNumbers(pageRange, total);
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
      const embedded = await output.embedPage(page, cropBox(box, layout.trim, rotation));
      const sideways = rotation === 90 || rotation === 270;
      const placement = centred(sideways ? embedded.height : embedded.width, sideways ? embedded.width : embedded.height, sheet, layout.scale);
      sheet.drawPage(embedded, {
        x: placement.x + (rotation === 180 || rotation === 270 ? placement.width : 0),
        y: placement.y + (rotation === 90 || rotation === 180 ? placement.height : 0),
        width: sideways ? placement.height : placement.width,
        height: sideways ? placement.width : placement.height,
        rotate: degrees(-rotation),
      });
    }
  } else {
    let image;
    try {
      image = bytes[0] === 255 && bytes[1] === 216 ? await output.embedJpg(bytes) : await output.embedPng(bytes);
    } catch {
      throw new RequestError(422, "Print layout supports PNG and JPEG images. Use the original layout for other formats.");
    }
    const sheet = addSheet();
    // Use 300 pixels per inch when an image is printed at actual size.
    const pointsPerPixel = 72 / 300;
    const crop = cropBox({ x: 0, y: 0, width: image.width, height: image.height }, layout.trim, 0);
    const sourceWidth = crop.right - crop.left, sourceHeight = crop.top - crop.bottom;
    const placed = centred(sourceWidth * pointsPerPixel, sourceHeight * pointsPerPixel, sheet, layout.scale);
    const scale = placed.width / sourceWidth;
    sheet.pushOperators(pushGraphicsState(), rectangle(placed.x, placed.y, placed.width, placed.height), clip(), endPath());
    sheet.drawImage(image, { x: placed.x - crop.left * scale, y: placed.y - crop.bottom * scale,
      width: image.width * scale, height: image.height * scale });
    sheet.pushOperators(popGraphicsState());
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
