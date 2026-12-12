export interface PrintOptions {
  copies: number;
  colorType: "grayscale" | "color";
  duplex: "one-sided" | "long-edge";
  jobName: string;
  size?: { width: number; height: number };
  units?: "mm";
  orientation?: "portrait" | "landscape";
  scaleContent?: boolean;
}

export interface PrintDocument {
  type: "pixel";
  format: "pdf" | "image" | "html";
  flavor: "file" | "plain";
  data: string;
  options?: { pageRanges: string };
}

// Wire defaults for qz-tray 2.3.0. The signer verifies the full request,
// including options that could otherwise change its destination or output.
export const qzDefaults = {
  bounds: null, density: 0, fallbackDensity: null, interpolation: "bicubic",
  legacy: false, margins: 0, orientation: null, paperThickness: null, printerTray: null,
  rasterize: false, rotation: 0, scaleContent: true, size: null, units: "in",
  forceRaw: false, encoding: null, spool: null,
};

export const testPage: PrintDocument = {
  type: "pixel", format: "html", flavor: "plain",
  data: '<html><body style="font-family:sans-serif"><h1>PaperFlow</h1><p>Printer setup test.</p></body></html>',
};

export const testOptions: PrintOptions = {
  copies: 1, colorType: "grayscale", duplex: "one-sided", jobName: "PaperFlow test page",
};
