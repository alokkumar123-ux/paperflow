"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, Printer, X } from "lucide-react";
import { authFetch } from "@/lib/auth-fetch";
import { initialPrintLayout, paperSizes, parsePrintLayout, type PrintLayout } from "@/lib/print-layout";

interface Props {
  orderId: string;
  ticketNumber: string;
  files: string[];
  initialIndex: number;
  jobSummary: string;
  onClose: () => void;
  onPrint: (layout?: PrintLayout) => void;
}

const trimEdges = ["left", "top", "right", "bottom"] as const;

export default function PrintLayoutDialog({ orderId, ticketNumber, files, initialIndex, jobSummary, onClose, onPrint }: Props) {
  const [layout, setLayout] = useState(initialPrintLayout);
  const [index, setIndex] = useState(initialIndex);
  const [preview, setPreview] = useState<{ url: string; index: number; layout: PrintLayout }>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);

  useEffect(() => {
    setError("");
    setPreview(undefined);
    if (!parsePrintLayout(layout)) {
      setError("Leave at least 10% of the page on each axis.");
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    let url = "";
    setLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const result = await authFetch("/api/print/layout", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orderId, index, layout }), signal: controller.signal,
        });
        const pdf = await result.blob();
        if (!controller.signal.aborted) {
          url = URL.createObjectURL(pdf);
          setPreview({ url, index, layout });
        }
      } catch (problem) {
        if (!controller.signal.aborted) setError(problem instanceof Error ? problem.message : "Could not prepare the preview.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [orderId, index, layout]);

  const display = preview?.index === index && preview.layout === layout ? preview.url : undefined;
  return (
    <dialog ref={dialog} aria-labelledby="print-layout-title" onCancel={onClose}
      className="m-auto max-h-[92dvh] w-[min(960px,calc(100%-24px))] overflow-auto rounded-2xl border-2 border-black bg-white p-0 text-neutral-900 shadow-[6px_6px_0px_#191919] backdrop:bg-black/60">
      <header className="flex items-start justify-between gap-4 border-b border-neutral-200 px-5 py-4">
        <div>
          <h2 id="print-layout-title" className="text-lg font-black">Print layout</h2>
          <p className="mt-1 text-sm text-neutral-600">{ticketNumber} · {jobSummary}</p>
        </div>
        <button type="button" aria-label="Close print layout" onClick={onClose} className="rounded p-2 hover:bg-neutral-100"><X size={18} /></button>
      </header>
      <div className="grid gap-5 p-5 md:grid-cols-[minmax(0,1fr)_minmax(240px,300px)]">
        <div className="grid min-h-[280px] place-items-center overflow-hidden rounded-xl border border-neutral-200 bg-neutral-100 md:min-h-[490px]" aria-busy={loading}>
          {display ? (
            <iframe title="Preview of centered print layout" src={display + "#toolbar=0"} className="h-[55dvh] min-h-[280px] w-full border-0" />
          ) : (
            <p role={error ? "alert" : "status"} className="flex items-center gap-2 p-4 text-center text-sm text-neutral-700">
              {loading && <Loader2 size={16} className="shrink-0 animate-spin" />}
              {error || "Preparing preview…"}
            </p>
          )}
        </div>
        <div className="space-y-4 text-sm">
          {files.length > 1 && <label className="block font-bold">Preview file
            <select value={index} onChange={(event) => setIndex(Number(event.target.value))} className="mt-1 block w-full rounded-lg border border-neutral-400 p-2 font-normal">
              {files.map((name, i) => <option key={i} value={i}>{name}</option>)}
            </select>
          </label>}
          <div className="grid grid-cols-2 gap-3">
            <label className="font-bold">Paper
              <select value={layout.paper} onChange={(event) => setLayout({ ...layout, paper: event.target.value as PrintLayout["paper"] })} className="mt-1 block w-full rounded-lg border border-neutral-400 p-2 font-normal">
                {Object.keys(paperSizes).map((paper) => <option key={paper}>{paper}</option>)}
              </select>
            </label>
            <label className="font-bold">Orientation
              <select value={layout.orientation} onChange={(event) => setLayout({ ...layout, orientation: event.target.value as PrintLayout["orientation"] })} className="mt-1 block w-full rounded-lg border border-neutral-400 p-2 font-normal">
                <option value="portrait">Portrait</option>
                <option value="landscape">Landscape</option>
              </select>
            </label>
          </div>
          <label className="block font-bold">Scale
            <select value={layout.scale} onChange={(event) => setLayout({ ...layout, scale: event.target.value as PrintLayout["scale"] })} className="mt-1 block w-full rounded-lg border border-neutral-400 p-2 font-normal">
              <option value="fit">Fit and center</option>
              <option value="actual">Actual size and center</option>
            </select>
          </label>
          <fieldset className="space-y-2">
            <legend className="font-bold">Trim edges (%)</legend>
            <div className="grid grid-cols-2 gap-2">
              {trimEdges.map((edge) => <label key={edge} className="capitalize">{edge}
                <input type="number" min={0} max={80} step={1} value={layout.trim[edge]}
                  onChange={(event) => setLayout({ ...layout, trim: { ...layout.trim, [edge]: Math.max(0, Math.min(80, Number(event.target.value))) } })}
                  className="mt-1 block w-full rounded-lg border border-neutral-400 p-2" />
              </label>)}
            </div>
          </fieldset>
          <p className="text-xs text-neutral-600">Preview shows the first selected page. Check all files before trimming because these settings apply to every printed page.</p>
          {layout.scale === "actual" && <p className="text-xs text-neutral-600">Images use 300 pixels per inch at actual size.</p>}
        </div>
      </div>
      <footer className="flex flex-wrap justify-end gap-2 border-t border-neutral-200 p-5">
        <button type="button" onClick={() => onPrint()} className="rounded-lg border border-neutral-800 px-4 py-2 text-sm font-bold">Print original</button>
        <button type="button" onClick={() => onPrint(layout)} disabled={!display} className="flex items-center gap-2 rounded-lg bg-neutral-900 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
          <Printer size={16} /> Print with layout
        </button>
      </footer>
    </dialog>
  );
}
