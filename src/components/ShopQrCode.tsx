"use client";

import { useRef } from "react";
import { Download } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";

const foreground = "#000000";
const minimumExportSize = 1536;

export default function ShopQrCode({ url, shopName }: { url: string; shopName: string }) {
  const qr = useRef<SVGSVGElement>(null);

  function downloadPng() {
    const svg = qr.current;
    const modules = svg?.viewBox.baseVal.width;
    const path = svg?.querySelector(`path[fill="${foreground}"]`)?.getAttribute("d");
    if (!modules || !path) return;

    // Draw the vector at a whole number of pixels per module, including the white border.
    const pixelsPerModule = Math.ceil(minimumExportSize / modules);
    const size = modules * pixelsPerModule;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context) return;

    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, size, size);
    context.scale(pixelsPerModule, pixelsPerModule);
    context.fillStyle = foreground;
    context.fill(new Path2D(path));

    const link = document.createElement("a");
    link.href = canvas.toDataURL("image/png");
    link.download = `PaperFlow-QR-${shopName.replace(/\s+/g, "_")}.png`;
    link.click();
  }

  return (
    <div className="flex items-center gap-3">
      <button type="button" onClick={downloadPng} aria-label={`Download ${shopName} QR code`}
        className="inline-block cursor-pointer rounded-lg border-2 border-[#191919] bg-white shadow-[2px_2px_0px_#191919] transition-shadow hover:shadow-[3px_3px_0px_#e75325]">
        <QRCodeSVG ref={qr} value={url} size={96} level="M" marginSize={4} fgColor={foreground} aria-hidden="true" />
      </button>
      <button type="button" onClick={downloadPng} aria-label={`Download ${shopName} QR as PNG`}
        className="flex cursor-pointer items-center gap-1 rounded border border-neutral-300 bg-neutral-50 px-2 py-1.5 text-[11px] font-bold text-[#191919] hover:bg-white hover:text-[#e75325]">
        <Download className="h-3 w-3" aria-hidden="true" />
        PNG
      </button>
    </div>
  );
}
