export const paperSizes = {
  A4: { width: 210, height: 297 },
  A5: { width: 148, height: 210 },
  Letter: { width: 215.9, height: 279.4 },
} as const;

export interface PrintLayout {
  paper: keyof typeof paperSizes;
  orientation: "portrait" | "landscape";
  scale: "fit" | "actual";
  trim: { left: number; top: number; right: number; bottom: number };
}

export const initialPrintLayout: PrintLayout = {
  paper: "A4", orientation: "portrait", scale: "fit",
  trim: { left: 0, top: 0, right: 0, bottom: 0 },
};

export function parsePrintLayout(input: unknown): PrintLayout | null {
  if (!input || typeof input !== "object") return null;
  const { paper, orientation, scale, trim } = input as Partial<PrintLayout>;
  if (paper !== "A4" && paper !== "A5" && paper !== "Letter") return null;
  if (orientation !== "portrait" && orientation !== "landscape") return null;
  if (scale !== "fit" && scale !== "actual") return null;
  if (!trim || typeof trim !== "object") return null;
  const { left, top, right, bottom } = trim;
  if (![left, top, right, bottom].every((edge) => Number.isInteger(edge) && edge >= 0 && edge <= 80) ||
      left + right > 90 || top + bottom > 90) return null;
  return { paper, orientation, scale, trim: { left, top, right, bottom } };
}

export function layoutPrintOptions(layout: PrintLayout) {
  return {
    size: paperSizes[layout.paper],
    units: "mm" as const,
    orientation: layout.orientation,
    scaleContent: false,
  };
}
