import { Readable } from "node:stream";
import { PDFDocument, clip, concatTransformationMatrix, degrees, endPath, popGraphicsState, pushGraphicsState, rectangle, type PDFEmbeddedPage, type PDFPage } from "pdf-lib";
import { maxFileBytes } from "@/lib/collections";
import { orderFiles, shopObject } from "@/lib/order-files";
import { centredFrame, fullPage, margin, paperGeometry, rotatedPage, type PageEdit, type PageRect, type PrintLayout } from "@/lib/print-layout";
import { RequestError } from "@/lib/server-access";
import { makePersonCutout } from "@/lib/print-person-cutout";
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

export async function layoutSourceResponse(file: OrderFile, shopId: string, mime?: "application/pdf" | "image/jpeg" | "image/png") {
  const { original, format } = await checkedSource(file, shopId);
  const stream = Readable.toWeb(original.createReadStream()) as ReadableStream<Uint8Array>;
  return new Response(stream, {
    headers: {
      "Content-Type": mime ?? (format === "pdf" ? "application/pdf" : "application/octet-stream"),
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

type LayoutSource = { bytes: Uint8Array; format: "pdf" | "image"; pageRange: string };

export async function makeLaidOutDocument(files: OrderFile[], shopId: string, layout: PrintLayout, preview: boolean, index: number) {
  async function readFile(fileIndex: number): Promise<LayoutSource> {
    const file = files[fileIndex];
    if (!file) throw new RequestError(422, "The copied page's file is unavailable.");
    const { original, format } = await checkedSource(file, shopId);
    const [bytes] = await original.download();
    return { bytes, format, pageRange: file.pageRange };
  }

  const { bytes, format, pageRange } = await readFile(index);
  return renderPrintLayout(bytes, format, pageRange, layout, preview, index, readFile);
}

export async function renderPrintLayout(
  bytes: Uint8Array, format: "pdf" | "image", pageRange: string, layout: PrintLayout, preview = false, index = 0,
  readCopySource?: (fileIndex: number) => Promise<LayoutSource>,
) {
  const output = await PDFDocument.create();
  const { width, height } = paperGeometry(layout);
  const edits = layout.edits?.[index];
  const trim = layout.trim;
  const baseCrop = trim
    ? { x: trim.left / 100, y: trim.top / 100, width: (100 - trim.left - trim.right) / 100, height: (100 - trim.top - trim.bottom) / 100 }
    : fullPage;
  const embeddedPages = new WeakMap<PDFPage, Map<string, PDFEmbeddedPage>>();

  async function loadSource(source: LayoutSource, fileIndex: number) {
    if (source.format === "image") {
      const mask = layout.backgroundMasks?.[fileIndex];
      if (mask) {
        try {
          const { png, width, height } = await makePersonCutout(source.bytes, mask, layout.photoBackgrounds?.[fileIndex]);
          return { image: await output.embedPng(png), width, height, selected: [1] } as const;
        } catch {
          throw new RequestError(422, "PaperFlow could not prepare the photo cutout. Restore its background and try again.");
        }
      }
      try {
        const image = source.bytes[0] === 255 && source.bytes[1] === 216
          ? await output.embedJpg(source.bytes) : await output.embedPng(source.bytes);
        return { image, width: image.width, height: image.height, selected: [1] } as const;
      } catch {
        throw new RequestError(422, "Print layout supports PNG and JPEG images. Use the original layout for other formats.");
      }
    }

    let pdf: PDFDocument;
    try {
      pdf = await PDFDocument.load(source.bytes, { updateMetadata: false });
      const form = pdf.getForm();
      if (form.getFields().length) form.flatten({ updateFieldAppearances: false });
    } catch {
      throw new RequestError(422, "PaperFlow could not lay out this PDF. Try printing with the original layout.");
    }
    const total = pdf.getPageCount();
    if (!total) throw new RequestError(422, "This PDF has no pages.");
    return { pdf, selected: getSelectedPageNumbers(source.pageRange, total) } as const;
  }

  async function drawSource(source: Awaited<ReturnType<typeof loadSource>>, number: number, sheet: PDFPage, edit?: PageEdit) {
    const region = edit?.crop ?? baseCrop;
    if (source.pdf) {
      const page = source.pdf.getPage(number - 1);
      if (!page.node.Contents()) return;
      const rotation = (page.getRotation().angle + 360) % 360;
      const media = page.getMediaBox(), visible = page.getCropBox();
      const x = Math.max(visible.x, media.x), y = Math.max(visible.y, media.y);
      const box = { x, y,
        width: Math.min(visible.x + visible.width, media.x + media.width) - x,
        height: Math.min(visible.y + visible.height, media.y + media.height) - y };
      if (box.width <= 0 || box.height <= 0) throw new RequestError(422, "This PDF has an invalid page boundary.");
      const cropped = cropBox(box, region, rotation);
      const cacheKey = [cropped.left, cropped.bottom, cropped.right, cropped.top].join(",");
      const cached = embeddedPages.get(page) ?? new Map<string, PDFEmbeddedPage>();
      const embedded = cached.get(cacheKey) ?? await output.embedPage(page, cropped);
      cached.set(cacheKey, embedded);
      embeddedPages.set(page, cached);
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
    } else {
      const image = source.image;
      // Use 300 pixels per inch when an image is printed at actual size.
      const pointsPerPixel = 72 / 300;
      const crop = cropBox({ x: 0, y: 0, width: image.width, height: image.height }, region, 0);
      const sourceWidth = crop.right - crop.left, sourceHeight = crop.top - crop.bottom;
      const placed = placePage(sheet, sourceWidth / image.width * source.width * pointsPerPixel,
        sourceHeight / image.height * source.height * pointsPerPixel, layout, edit);
      const scaleX = placed.width / sourceWidth, scaleY = placed.height / sourceHeight;
      sheet.pushOperators(pushGraphicsState(), rectangle(placed.x, placed.y, placed.width, placed.height), clip(), endPath());
      sheet.drawImage(image, { x: placed.x - crop.left * scaleX, y: placed.y - crop.bottom * scaleY,
        width: image.width * scaleX, height: image.height * scaleY });
      sheet.pushOperators(popGraphicsState());
    }
    if (edit?.rotation) sheet.pushOperators(popGraphicsState());
  }

  const source = await loadSource({ bytes, format, pageRange }, index);
  const sources = new Map([[index, source]]);
  const selected = source.selected.filter((number) => !edits?.[number]?.removed);
  if (!selected.length) throw new RequestError(422, "This file has no pages left to print.");
  for (const number of preview ? selected.slice(0, 1) : selected) {
    const sheet = output.addPage([width, height]);
    const edit = edits?.[number];
    await drawSource(source, number, sheet, edit);
    for (const copy of edit?.copies ?? []) {
      let copiedSource = sources.get(copy.file);
      if (!copiedSource) {
        if (!readCopySource) throw new RequestError(422, "The copied page's file is unavailable.");
        copiedSource = await loadSource(await readCopySource(copy.file), copy.file);
        sources.set(copy.file, copiedSource);
      }
      if (!copiedSource.selected.some((page) => page === copy.page)) {
        throw new RequestError(422, "The copied page is unavailable.");
      }
      await drawSource(copiedSource, copy.page, sheet, copy);
    }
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
