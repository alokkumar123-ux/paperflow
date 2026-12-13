
import { maxFiles } from "@/lib/collections";
import { isPhotoBackground } from "@/lib/photo-background";
import { isPersonMask } from "@/lib/person-mask";

export const paperSizes = {
  A4: { width: 210, height: 297 },
  A5: { width: 148, height: 210 },
  Letter: { width: 215.9, height: 279.4 },
} as const;

// Coordinates are fractions measured from the top-left of the visible source or printable area.
export interface PageRect { x: number; y: number; width: number; height: number }
export interface PageEdit {
  crop?: PageRect;
  frame?: PageRect;
  rotation?: number; // Clockwise degrees from the visible source orientation.
  removed?: true;
  copies?: PageCopy[];
}

export interface PageCopy {
  file: number;
  page: number;
  crop: PageRect;
  frame: PageRect;
  rotation?: number;
}

export const maxPageCopies = 1000;

type Trims = { left: number; top: number; right: number; bottom: number };

export interface PrintLayout {
  paper: keyof typeof paperSizes;
  orientation: "portrait" | "landscape";
  scale: "fit" | "actual";
  trim?: Trims;
  edits?: Record<number, Record<number, PageEdit>>;
  backgroundMasks?: Record<number, string>;
  photoBackgrounds?: Record<number, string>;
}

export const initialPrintLayout: PrintLayout = { paper: "A4", orientation: "portrait", scale: "fit" };
export const fullPage: PageRect = { x: 0, y: 0, width: 1, height: 1 };
export const minPageRectSize = 0.02;
export const margin = 8 * 72 / 25.4;

function record(input: unknown): input is Record<string, unknown> {
  return !!input && typeof input === "object" && !Array.isArray(input);
}

function parseRect(input: unknown): PageRect | null {
  if (!record(input)) return null;
  const { x, y, width, height } = input;
  if (typeof x !== "number" || typeof y !== "number" || typeof width !== "number" || typeof height !== "number" ||
      ![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 ||
      width <= 0 || height <= 0 ||
      x + width > 1 + 1e-8 || y + height > 1 + 1e-8) return null;
  return { x, y, width, height };
}

function validRotation(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= -180 && value < 180;
}

function parseCopy(input: unknown): PageCopy | null {
  if (!record(input)) return null;
  const { file, page, rotation } = input;
  const crop = parseRect(input.crop), frame = parseRect(input.frame);
  if (!crop || !frame || typeof file !== "number" || !Number.isInteger(file) || file < 0 || file >= maxFiles ||
      typeof page !== "number" || !Number.isInteger(page) || page < 1 || page > 999_999_999 ||
      (rotation !== undefined && !validRotation(rotation))) return null;
  return { file, page, crop, frame, ...(rotation && { rotation }) };
}

export function parsePrintLayout(input: unknown): PrintLayout | null {
  if (!record(input)) return null;
  const { paper, orientation, scale, trim, edits, backgroundMasks, photoBackgrounds } = input;
  if (paper !== "A4" && paper !== "A5" && paper !== "Letter") return null;
  if (orientation !== "portrait" && orientation !== "landscape") return null;
  if (scale !== "fit" && scale !== "actual") return null;
  const layout: PrintLayout = { paper, orientation, scale };
  // Active print attempts created before the visual editor can still use their saved trim.
  if (trim !== undefined) {
    if (!record(trim)) return null;
    const { left, top, right, bottom } = trim;
    if (typeof left !== "number" || typeof top !== "number" || typeof right !== "number" || typeof bottom !== "number" ||
        ![left, top, right, bottom].every((edge) => Number.isInteger(edge) && edge >= 0 && edge <= 80) ||
        left + right > 90 || top + bottom > 90) return null;
    layout.trim = { left, top, right, bottom };
  }
  if (backgroundMasks !== undefined) {
    if (!record(backgroundMasks)) return null;
    const masks: Record<number, string> = {};
    let maskBytes = 0;
    for (const [index, mask] of Object.entries(backgroundMasks)) {
      if (!/^(0|[1-9]\d*)$/.test(index) || Number(index) >= maxFiles || !isPersonMask(mask) || (maskBytes += mask.length) > 440_000) return null;
      masks[Number(index)] = mask;
    }
    layout.backgroundMasks = masks;
  }
  if (photoBackgrounds !== undefined) {
    if (!record(photoBackgrounds)) return null;
    const backgrounds: Record<number, string> = {};
    let total = 0;
    for (const [index, background] of Object.entries(photoBackgrounds)) {
      if (!/^(0|[1-9]\d*)$/.test(index) || !layout.backgroundMasks?.[Number(index)] ||
          !isPhotoBackground(background) || (total += background.length) > 180_000) return null;
      backgrounds[Number(index)] = background;
    }
    layout.photoBackgrounds = backgrounds;
  }
  if (edits === undefined) return layout;
  if (!record(edits)) return null;
  const fileEdits: NonNullable<PrintLayout["edits"]> = {};
  let total = 0, totalCopies = 0;
  for (const [index, pages] of Object.entries(edits)) {
    if (!/^(0|[1-9]\d*)$/.test(index) || Number(index) >= maxFiles || !record(pages)) return null;
    const pageEdits: Record<number, PageEdit> = {};
    for (const [number, edit] of Object.entries(pages)) {
      if (++total > 1000 || !/^[1-9]\d{0,8}$/.test(number) || !record(edit)) return null;
      const crop = parseRect(edit.crop), frame = parseRect(edit.frame);
      const removed = edit.removed === true;
      const rotation = edit.rotation;
      if (rotation !== undefined && !validRotation(rotation)) return null;
      const copies: PageCopy[] = [];
      if (edit.copies !== undefined) {
        if (!Array.isArray(edit.copies) || (totalCopies += edit.copies.length) > maxPageCopies) return null;
        for (const entry of edit.copies) {
          const copy = parseCopy(entry);
          if (!copy) return null;
          copies.push(copy);
        }
      }
      if ((edit.crop !== undefined && !crop) || (edit.frame !== undefined && !frame) ||
          (edit.removed !== undefined && !removed) || (!crop && !frame && !removed && !rotation && !copies.length)) return null;
      pageEdits[Number(number)] = {
        ...(crop && { crop }), ...(frame && { frame }), ...(rotation && { rotation }),
        ...(removed && { removed: true }), ...(copies.length && { copies }),
      };
    }
    fileEdits[Number(index)] = pageEdits;
  }
  layout.edits = fileEdits;
  return layout;
}

export function paperGeometry(layout: PrintLayout) {
  const paper = paperSizes[layout.paper];
  const [width, height] = layout.orientation === "landscape" ? [paper.height, paper.width] : [paper.width, paper.height];
  return { width: width * 72 / 25.4, height: height * 72 / 25.4 };
}

export function rotatedPage(width: number, height: number, rotation: number) {
  const radians = rotation * Math.PI / 180;
  const cos = Math.cos(radians), sin = Math.sin(radians);
  return {
    cos, sin,
    width: Math.abs(width * cos) + Math.abs(height * sin),
    height: Math.abs(width * sin) + Math.abs(height * cos),
  };
}

export function centreRotatedFrame(frame: PageRect, widthRatio: number, heightRatio: number): PageRect {
  const width = frame.width * widthRatio, height = frame.height * heightRatio;
  const fit = Math.min(1, 1 / width, 1 / height);
  const nextWidth = width * fit, nextHeight = height * fit;
  return {
    x: Math.max(0, Math.min(1 - nextWidth, frame.x + (frame.width - nextWidth) / 2)),
    y: Math.max(0, Math.min(1 - nextHeight, frame.y + (frame.height - nextHeight) / 2)),
    width: nextWidth, height: nextHeight,
  };
}

export function centredFrame(sourceWidth: number, sourceHeight: number, layout: PrintLayout): PageRect | null {
  const paper = paperGeometry(layout);
  const usableWidth = paper.width - 2 * margin, usableHeight = paper.height - 2 * margin;
  const fit = Math.min(usableWidth / sourceWidth, usableHeight / sourceHeight);
  if (layout.scale === "actual" && fit < 1 - 1e-8) return null;
  const ratio = layout.scale === "fit" ? fit : 1;
  const width = sourceWidth * ratio / usableWidth, height = sourceHeight * ratio / usableHeight;
  return { x: (1 - width) / 2, y: (1 - height) / 2, width, height };
}

export function layoutPrintOptions(layout: PrintLayout) {
  return {
    size: paperSizes[layout.paper],
    units: "mm" as const,
    orientation: layout.orientation,
    scaleContent: false,
  };
}
