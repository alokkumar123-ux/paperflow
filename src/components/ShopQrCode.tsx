"use client";

import { useRef, useState } from "react";
import { Download } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";

const foreground = "#000000";
const minimumQrSize = 1536;
const ink = "#1b1918";
const accent = "#d94820";
const logoPath = "/paperflow-qr-mark.png";

function wrapShopName(context: CanvasRenderingContext2D, name: string, maxWidth: number) {
  const lines: string[] = [];
  let line = "";
  for (const word of name.trim().split(/\s+/)) {
    const candidate = line ? line + " " + word : word;
    if (line && context.measureText(candidate).width > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  return [...lines, line];
}

export default function ShopQrCode({ url, shopName }: { url: string; shopName: string }) {
  const qr = useRef<SVGSVGElement>(null);
  const [error, setError] = useState("");
  const [preparing, setPreparing] = useState(false);

  async function downloadPng() {
    const svg = qr.current;
    const modules = svg?.viewBox.baseVal.width;
    const path = svg?.querySelector(`path[fill="${foreground}"]`)?.getAttribute("d");
    if (!modules || !path) return;

    setPreparing(true);
    setError("");
    try {
      const logo = new Image();
      logo.src = logoPath;
      await logo.decode();

      // Keep the QR at a whole number of pixels per module, including the white border.
      const pixelsPerModule = Math.ceil(minimumQrSize / modules);
      const qrSize = modules * pixelsPerModule;
      const qrLeft = 120;
      const width = qrSize + qrLeft * 2;
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas is unavailable.");

      const nameFont = "bold 114px Arial, sans-serif";
      context.font = nameFont;
      const nameWidth = width - 280;
      const nameLines = wrapShopName(context, shopName, nameWidth);
      const qrTop = 455 + (nameLines.length - 1) * 124;
      const height = qrTop + qrSize + 235;
      canvas.width = width;
      canvas.height = height;

      context.fillStyle = "#f7f4ed";
      context.fillRect(0, 0, width, height);
      context.fillStyle = accent;
      context.fillRect(0, 0, width, 18);

      const center = width / 2;
      context.font = "bold 76px Arial, sans-serif";
      context.textBaseline = "middle";
      const wordmark = "PaperFlow";
      const lockupWidth = 140 + 28 + context.measureText(wordmark).width;
      const lockupLeft = (width - lockupWidth) / 2;
      const logoScale = 140 / Math.max(logo.naturalWidth, logo.naturalHeight);
      const logoWidth = logo.naturalWidth * logoScale, logoHeight = logo.naturalHeight * logoScale;
      context.drawImage(logo, lockupLeft + (140 - logoWidth) / 2, 90 + (140 - logoHeight) / 2, logoWidth, logoHeight);
      context.fillStyle = ink;
      context.fillText(wordmark, lockupLeft + 168, 160);

      context.fillStyle = accent;
      context.fillRect(center - 46, 252, 92, 8);
      context.fillStyle = ink;
      context.font = nameFont;
      context.textAlign = "center";
      nameLines.forEach((line, index) => context.fillText(line, center, 352 + index * 124, nameWidth));

      context.fillStyle = "#ffffff";
      context.beginPath();
      context.roundRect(qrLeft - 26, qrTop - 26, qrSize + 52, qrSize + 52, 56);
      context.fill();

      context.save();
      context.translate(qrLeft, qrTop);
      context.scale(pixelsPerModule, pixelsPerModule);
      context.fillStyle = foreground;
      context.fill(new Path2D(path));
      context.restore();

      context.fillStyle = ink;
      context.font = "bold 55px Arial, sans-serif";
      context.fillText("Scan to send files for printing", center, qrTop + qrSize + 135);

      const link = document.createElement("a");
      link.href = canvas.toDataURL("image/png");
      link.download = `PaperFlow-QR-${shopName.replace(/\s+/g, "_")}.png`;
      link.click();
    } catch {
      setError("Could not download the QR card. Please try again.");
    } finally {
      setPreparing(false);
    }
  }

  return (
    <div>
      <div className="flex items-center gap-3">
        <button type="button" onClick={downloadPng} disabled={preparing} aria-label={`Download ${shopName} QR code`}
          className="inline-block cursor-pointer rounded-lg border-2 border-[#191919] bg-white shadow-[2px_2px_0px_#191919] transition-shadow hover:shadow-[3px_3px_0px_#e75325] disabled:opacity-50">
          <QRCodeSVG ref={qr} value={url} size={96} level="M" marginSize={4} fgColor={foreground} aria-hidden="true" />
        </button>
        <button type="button" onClick={downloadPng} disabled={preparing} aria-label={`Download ${shopName} QR card as PNG`}
          className="flex cursor-pointer items-center gap-1 rounded border border-neutral-300 bg-neutral-50 px-2 py-1.5 text-[11px] font-bold text-[#191919] hover:bg-white hover:text-[#e75325] disabled:opacity-50">
          <Download className="h-3 w-3" aria-hidden="true" />
          {preparing ? "Preparing…" : "QR card"}
        </button>
      </div>
      {error && <p role="alert" className="mt-2 text-xs text-red-700">{error}</p>}
    </div>
  );
}
