
"use client";

import { Eye, Download, Eraser, ImagePlus, ScanFace, X } from "lucide-react";
import { cutoutModeLabels, type CutoutMode, type CutoutProgress } from "@/lib/cutout-models";
import { backgroundPresets } from "@/lib/photo-background";

const button = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-neutral-400 px-2.5 py-2 text-sm font-bold hover:bg-neutral-100 disabled:opacity-40";

export default function PhotoBackgroundTools({
  mode, active, comparing, busy, progress, cancellable, model, notice, error, background, onMode, onRun, onCancel,
  onCompare, onRefine, onOriginal, onBackground, onImage, onExport,
}: {
  mode: CutoutMode;
  active: boolean;
  comparing: boolean;
  busy: boolean;
  progress?: CutoutProgress;
  cancellable: boolean;
  model?: string;
  notice?: string;
  error?: string;
  background: string;
  onMode: (mode: CutoutMode) => void;
  onRun: () => void;
  onCancel: () => void;
  onCompare: () => void;
  onRefine: () => void;
  onOriginal: () => void;
  onBackground: (color: string) => void;
  onImage: (file: File) => void;
  onExport: (format: "image/png" | "image/jpeg") => void;
}) {
  const choice = backgroundPresets.some(([color]) => color === background)
    ? background : (background.startsWith("data:") ? "image" : "custom");
  return (
    <section aria-label="Photo background" className="space-y-2 rounded-lg border border-neutral-200 p-2.5">
      <label className="block text-sm font-bold">Removal mode
        <select className="mt-1 w-full rounded-md border border-neutral-300 px-2 py-1.5" value={mode}
          disabled={busy} onChange={(event) => onMode(event.target.value as CutoutMode)}>
          {(Object.keys(cutoutModeLabels) as CutoutMode[]).map((key) => <option key={key} value={key}>{cutoutModeLabels[key]}</option>)}
        </select>
      </label>
      <div className="flex flex-wrap gap-1.5">
        <button type="button" disabled={busy} className={button + " flex-1"} onClick={onRun}><ScanFace size={15} /> Remove background</button>
        {busy && cancellable && <button type="button" className={button} onClick={onCancel} aria-label="Cancel background removal"><X size={16} /></button>}
      </div>
      {progress && <div role="status" className="text-xs text-neutral-700">
        {progress.text}
        {progress.fraction !== undefined && <progress className="mt-1 block w-full" value={progress.fraction} max={1} aria-label="AI model download" />}
      </div>}
      {notice && <p role="status" className="text-xs text-amber-800">{notice}</p>}
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
      {active && (
        <div className="space-y-2 border-t border-neutral-200 pt-2">
          {model && <p className="text-xs text-neutral-600">{model}</p>}
          <div className="flex flex-wrap gap-1.5">
            <button type="button" disabled={busy} className={button} onClick={onCompare} aria-pressed={comparing}>
              <Eye size={15} /> {comparing ? "Show cutout" : "Show original"}
            </button>
            <button type="button" disabled={busy} className={button} onClick={onRefine}><Eraser size={15} /> Refine</button>
            <button type="button" disabled={busy} className={button} onClick={onOriginal}>Restore background</button>
          </div>
          <label className="block text-sm font-bold">Replacement background
            <select className="mt-1 w-full rounded-md border border-neutral-300 px-2 py-1.5" value={choice} disabled={busy}
              onChange={(event) => { if (event.target.value !== "image") onBackground(event.target.value === "custom" ? "#f0f0f0" : event.target.value); }}>
              {backgroundPresets.map(([color, label]) => <option key={color} value={color}>{label}</option>)}
              <option value="custom">Custom color</option>
              {choice === "image" && <option value="image">Custom image</option>}
            </select>
          </label>
          {choice === "custom" && (
            <label className="flex items-center gap-2 text-sm">Pick color
              <input type="color" value={background} disabled={busy} onChange={(event) => onBackground(event.target.value)} />
            </label>
          )}
          <label className="flex items-center gap-1.5 text-sm font-bold">
            <ImagePlus size={16} /> Background image
            <input type="file" aria-label="Upload background image" accept="image/png,image/jpeg" className="w-0 flex-1 text-xs" disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) onImage(file);
                event.currentTarget.value = "";
              }} />
          </label>
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className={button} disabled={busy} onClick={() => onExport("image/png")}><Download size={15} /> PNG</button>
            <button type="button" className={button} disabled={busy} onClick={() => onExport("image/jpeg")}><Download size={15} /> JPEG</button>
          </div>
        </div>
      )}
    </section>
  );
}
