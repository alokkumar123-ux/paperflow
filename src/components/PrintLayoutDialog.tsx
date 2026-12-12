
"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2, Printer, RotateCcw, RotateCw, Trash2, Undo2, X } from "lucide-react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import PrintLayoutSelection from "@/components/PrintLayoutSelection";
import { authFetch } from "@/lib/auth-fetch";
import { centreRotatedFrame, centredFrame, fullPage, initialPrintLayout, margin, paperGeometry, paperSizes, rotatedPage, type PageEdit, type PrintLayout } from "@/lib/print-layout";
import type { PrintOptions } from "@/lib/print-options";
import { getSelectedPageNumbers } from "@/lib/utils";

interface Props {
  orderId: string;
  ticketNumber: string;
  files: string[];
  initialIndex: number;
  jobSummary: string;
  orderColor: PrintOptions["colorType"];
  onClose: () => void;
  onPrint: (layout: PrintLayout | undefined, colorType: PrintOptions["colorType"]) => void;
}

type Preview = { url: string; width: number; height: number };
type Source = { index: number; pages: number[] } & ({ pdf: PDFDocumentProxy } | { image: Preview });
const selectClass = "mt-1 block w-full rounded-lg border border-neutral-400 bg-white p-2 font-normal";
const buttonClass = "rounded-lg border border-neutral-400 px-3 py-2 font-bold hover:bg-neutral-100 disabled:opacity-40";

export default function PrintLayoutDialog({ orderId, ticketNumber, files, initialIndex, jobSummary, orderColor, onClose, onPrint }: Props) {
  const [layout, setLayout] = useState(initialPrintLayout);
  const [colorType, setColorType] = useState(orderColor);
  const [index, setIndex] = useState(initialIndex);
  const [position, setPosition] = useState(0);
  const [mode, setMode] = useState<"crop" | "arrange">("arrange");
  const [source, setSource] = useState<Source>();
  const [pageCounts, setPageCounts] = useState<Record<number, number>>({});
  const [preview, setPreview] = useState<Preview & { source: Source; number: number }>();
  const [fileError, setFileError] = useState("");
  const [pageError, setPageError] = useState("");
  const [zoom, setZoom] = useState(1);
  const dialog = useRef<HTMLDialogElement>(null);
  const area = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let task: PDFDocumentLoadingTask | undefined;
    let imageUrl = "";
    setSource(undefined);
    setFileError("");
    async function openFile() {
      try {
        const result = await authFetch("/api/print/layout", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orderId, index, mode: "source" }), signal,
        });
        if (result.headers.get("Content-Type") === "application/pdf") {
          const range = decodeURIComponent(result.headers.get("X-PaperFlow-Page-Range") ?? "");
          const [pdfjs, data] = await Promise.all([import("pdfjs-dist"), result.arrayBuffer()]);
          if (signal.aborted) return;
          pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
          task = pdfjs.getDocument({ data });
          const pdf = await task.promise;
          const pages = getSelectedPageNumbers(range, pdf.numPages);
          if (!pages.length) throw new Error("There are no pages to preview.");
          if (!signal.aborted) {
            setPageCounts((current) => ({ ...current, [index]: pages.length }));
            setSource({ index, pages, pdf });
          }
        } else {
          const blob = await result.blob();
          if (signal.aborted) return;
          imageUrl = URL.createObjectURL(blob);
          const image = new Image();
          image.src = imageUrl;
          await image.decode();
          const pointsPerPixel = 72 / 300;
          if (!signal.aborted) {
            setPageCounts((current) => ({ ...current, [index]: 1 }));
            setSource({ index, pages: [1], image: {
              url: imageUrl, width: image.naturalWidth * pointsPerPixel, height: image.naturalHeight * pointsPerPixel,
            } });
          }
        }
      } catch (problem) {
        if (!signal.aborted) setFileError(problem instanceof Error ? problem.message : "Could not open the file.");
      }
    }
    void openFile();
    return () => {
      controller.abort();
      void task?.destroy().catch(() => {});
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    };
  }, [index, orderId]);

  const active = source?.index === index ? source : undefined;
  const number = active?.pages[position];

  useEffect(() => {
    if (!active || !number || !("pdf" in active)) return;
    const current = active;
    const pageNumber = number;
    let cancelled = false;
    let render: RenderTask | undefined;
    setPreview(undefined);
    setPageError("");
    async function drawPage() {
      try {
        const page = await current.pdf.getPage(pageNumber);
        if (cancelled) return;
        const { width, height } = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: 1800 / Math.max(width, height) });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        render = page.render({ canvas, viewport });
        await render.promise;
        if (!cancelled) setPreview({ url: canvas.toDataURL(), width, height, source: current, number: pageNumber });
      } catch {
        if (!cancelled) setPageError("PaperFlow could not preview this PDF page.");
      }
    }
    void drawPage();
    return () => {
      cancelled = true;
      render?.cancel();
    };
  }, [active, number]);

  const display = active && ("image" in active ? active.image : preview?.source === active && preview.number === number ? preview : undefined);
  const error = fileError || (active && "pdf" in active ? pageError : "");
  const pageEdit = number ? layout.edits?.[index]?.[number] : undefined;
  const removed = pageEdit?.removed === true;
  const hasPagesToPrint = files.some((_, fileIndex) =>
    pageCounts[fileIndex] === undefined ||
    Object.values(layout.edits?.[fileIndex] ?? {}).filter((edit) => edit.removed).length < pageCounts[fileIndex],
  );
  const crop = pageEdit?.crop ?? fullPage;
  const rotation = pageEdit?.rotation ?? 0;
  const cropWidth = (display?.width ?? 0) * crop.width;
  const cropHeight = (display?.height ?? 0) * crop.height;
  const bounds = rotatedPage(cropWidth, cropHeight, rotation);
  const frame = display && (pageEdit?.frame ?? centredFrame(bounds.width, bounds.height, layout));
  const paper = paperGeometry(layout);
  let pageTransform: string | undefined;
  if (frame && rotation) {
    // The selection stays aligned to the sheet, even when it has been stretched on one axis.
    const aspect = (paper.width - 2 * margin) * frame.width / ((paper.height - 2 * margin) * frame.height);
    const width = cropWidth / bounds.width, height = cropHeight / bounds.height;
    pageTransform = "matrix(" + [
      bounds.cos * width, bounds.sin * cropWidth / bounds.height / aspect,
      -bounds.sin * cropHeight / bounds.width * aspect, bounds.cos * height, 0, 0,
    ].join(",") + ")";
  }
  const boardWidth = mode === "crop" && display ? display.width : paper.width;
  const boardHeight = mode === "crop" && display ? display.height : paper.height;
  const previewColor = colorType === "grayscale" ? " grayscale" : "";

  function editPage(edit: PageEdit) {
    if (!number) return;
    setLayout((current) => {
      const pages = { ...current.edits?.[index] };
      if (edit.crop || edit.frame || edit.rotation || edit.removed) pages[number] = edit;
      else delete pages[number];
      return { ...current, edits: { ...current.edits, [index]: pages } };
    });
  }

  function togglePageRemoval() {
    const { removed, ...edit } = pageEdit ?? {};
    editPage({ ...edit, ...(removed ? {} : { removed: true }) });
  }

  function rotatePage(degrees: number) {
    if (!display || removed) return;
    const nextRotation = ((rotation + degrees + 180) % 360 + 360) % 360 - 180;
    const nextBounds = rotatedPage(cropWidth, cropHeight, nextRotation);
    const nextFrame = pageEdit?.frame && centreRotatedFrame(pageEdit.frame, nextBounds.width / bounds.width, nextBounds.height / bounds.height);
    editPage({ ...pageEdit, rotation: nextRotation || undefined, frame: nextFrame });
    setMode("arrange");
  }

  function switchFile(next: number) {
    setFileError("");
    setPageError("");
    setIndex(next);
    setPosition(0);
  }

  return (
    <dialog ref={dialog} aria-labelledby="print-layout-title" onCancel={onClose}
      className="m-auto h-[calc(100dvh-16px)] max-h-none w-[calc(100%-16px)] max-w-none flex-col overflow-hidden rounded-xl border-2 border-black bg-white p-0 text-neutral-900 shadow-[4px_4px_0px_#191919] backdrop:bg-black/60 open:flex">
      <header className="flex shrink-0 items-center justify-between gap-4 border-b border-neutral-200 px-4 py-2 md:px-5">
        <div>
          <h2 id="print-layout-title" className="text-lg font-black">Print layout</h2>
          <p className="mt-1 text-sm text-neutral-600">{ticketNumber} · {jobSummary}</p>
        </div>
        <button type="button" aria-label="Close print layout" onClick={onClose} className="rounded p-2 hover:bg-neutral-100"><X size={18} /></button>
      </header>
      <div className="grid min-h-0 flex-1 gap-3 overflow-y-auto p-3 md:grid-cols-[minmax(0,1fr)_258px] md:grid-rows-[minmax(0,1fr)] md:overflow-hidden">
        <div className="flex min-w-0 flex-col gap-2 md:min-h-0">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-sm">
            <div className="flex gap-1 rounded-lg bg-neutral-100 p-1" role="group" aria-label="Editing tool">
              {(["crop", "arrange"] as const).map((tool) => (
                <button key={tool} type="button" aria-pressed={mode === tool} onClick={() => setMode(tool)}
                  className={"rounded-md px-3 py-1.5 font-bold " + (mode === tool ? "bg-neutral-900 text-white" : "hover:bg-neutral-200")}>{tool === "crop" ? "Crop" : "Arrange"}</button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div role="group" aria-label="Page rotation" className="flex items-center gap-1">
                <button type="button" title="Rotate page left 90°" aria-label="Rotate page left 90 degrees"
                  className={buttonClass} disabled={!display || removed} onClick={() => rotatePage(-90)}><RotateCcw size={16} /></button>
                <output aria-label="Page angle" className="min-w-[3.5em] text-center tabular-nums">{rotation}°</output>
                <button type="button" title="Rotate page right 90°" aria-label="Rotate page right 90 degrees"
                  className={buttonClass} disabled={!display || removed} onClick={() => rotatePage(90)}><RotateCw size={16} /></button>
              </div>
              <label className="flex items-center gap-2">Zoom
                <select value={zoom} onChange={(event) => setZoom(Number(event.target.value))} className="rounded-lg border border-neutral-400 p-1.5">
                  <option value={1}>Fit</option><option value={1.5}>1.5×</option><option value={2}>2×</option>
                </select>
              </label>
            </div>
          </div>
          <div className="h-[48dvh] min-h-[220px] shrink-0 overflow-auto rounded-xl border border-neutral-200 bg-neutral-100 [container-type:size] md:h-auto md:min-h-0 md:flex-1" aria-busy={!removed && !display && !error}>
            {removed ? (
              <p role="status" className="grid h-full place-items-center p-4 text-center text-sm text-neutral-700">
                Page {number} is removed from this print job.
              </p>
            ) : display ? (
              <div className="grid min-h-full min-w-full place-items-center p-4" style={{ width: zoom * 100 + "%", height: zoom * 100 + "%" }}>
                <div className="relative bg-white shadow-md"
                  style={{ width: "min(" + (zoom * 100) + "cqw - 32px, (" + (zoom * 100) + "cqh - 32px) * " + (boardWidth / boardHeight) + ")", aspectRatio: boardWidth / boardHeight }}>
                  {mode === "crop" ? (
                    <div ref={area} className="absolute inset-0 overflow-hidden" key={"crop-" + index + "-" + number}>
                      <img src={display.url} alt="" draggable={false} className={"pointer-events-none absolute inset-0 size-full" + previewColor} />
                      <PrintLayoutSelection area={area} rect={crop} label="crop area" shade onChange={(next) => editPage({ ...pageEdit, crop: next })} />
                    </div>
                  ) : (
                    <div ref={area} className="absolute outline outline-dashed outline-neutral-300" key={"arrange-" + index + "-" + number}
                      style={{ inset: (100 * margin / paper.height) + "% " + (100 * margin / paper.width) + "%" }}>
                      {frame ? (
                        <PrintLayoutSelection area={area} rect={frame} label="page on paper" onRotate={rotatePage}
                          onChange={(next) => editPage({ ...pageEdit, frame: next })}>
                          <div className="pointer-events-none absolute inset-0 overflow-hidden" style={{ transform: pageTransform }}>
                            <img src={display.url} alt="" draggable={false} className={"absolute max-w-none" + previewColor}
                              style={{ left: (-100 * crop.x / crop.width) + "%", top: (-100 * crop.y / crop.height) + "%",
                                width: (100 / crop.width) + "%", height: (100 / crop.height) + "%" }} />
                          </div>
                        </PrintLayoutSelection>
                      ) : (
                        <p role="alert" className="p-4 text-center text-sm">This page is too large at actual size. Choose Fit and center or crop the page.</p>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <p role={error ? "alert" : "status"} className="flex h-full items-center justify-center gap-2 p-4 text-center text-sm text-neutral-700">
                {!error && <Loader2 size={16} className="shrink-0 animate-spin" />}{error || "Opening preview…"}
              </p>
            )}
          </div>
        </div>
        <div className="min-w-0 space-y-4 text-sm md:overflow-y-auto md:pr-2">
          {files.length > 1 && <label className="block font-bold">File
            <select value={index} onChange={(event) => switchFile(Number(event.target.value))} className={selectClass}>
              {files.map((name, i) => <option key={i} value={i}>{name}</option>)}
            </select>
          </label>}
          {active && <div>
            <label htmlFor="layout-page" className="block font-bold">Page</label>
            <div className="mt-1 flex items-stretch gap-1">
              <button type="button" aria-label="Previous page" className={buttonClass} disabled={position === 0} onClick={() => setPosition(position - 1)}><ChevronLeft size={16} /></button>
              <select id="layout-page" value={position} onChange={(event) => setPosition(Number(event.target.value))}
                className="min-w-0 flex-1 rounded-lg border border-neutral-400 bg-white p-2">
                {active.pages.map((page, i) => {
                  const edit = layout.edits?.[index]?.[page];
                  return <option key={page} value={i}>Page {page}{edit?.removed ? " · Removed" : edit ? " · Edited" : ""}</option>;
                })}
              </select>
              <button type="button" aria-label="Next page" className={buttonClass} disabled={position >= active.pages.length - 1} onClick={() => setPosition(position + 1)}><ChevronRight size={16} /></button>
              <button type="button" title={removed ? "Restore page" : "Remove page from print job"} aria-label={removed ? "Restore page" : "Remove page from print job"}
                onClick={togglePageRemoval} className={buttonClass + (removed ? "" : " text-red-700 hover:bg-red-50")}>
                {removed ? <Undo2 size={16} /> : <Trash2 size={16} />}
              </button>
            </div>
            {!hasPagesToPrint && <p role="status" className="mt-2 text-red-700">Restore at least one page to print with this layout.</p>}
          </div>}
          <div className="grid grid-cols-2 gap-2">
            <label className="font-bold">Paper
              <select value={layout.paper} onChange={(event) => setLayout({ ...layout, paper: event.target.value as PrintLayout["paper"] })} className={selectClass}>
                {Object.keys(paperSizes).map((size) => <option key={size}>{size}</option>)}
              </select>
            </label>
            <label className="font-bold">Paper orientation
              <select value={layout.orientation} onChange={(event) => setLayout({ ...layout, orientation: event.target.value as PrintLayout["orientation"] })} className={selectClass}>
                <option value="portrait">Portrait</option><option value="landscape">Landscape</option>
              </select>
            </label>
          </div>
          <label className="block font-bold">Print color
            <select value={colorType} onChange={(event) => setColorType(event.target.value === "color" ? "color" : "grayscale")} className={selectClass}>
              <option value="grayscale">Black &amp; white</option>
              <option value="color">Color</option>
            </select>
          </label>
          <label className="block font-bold">Default scale
            <select value={layout.scale} onChange={(event) => setLayout({ ...layout, scale: event.target.value as PrintLayout["scale"] })} className={selectClass}>
              <option value="fit">Fit and center</option><option value="actual">Actual size and center</option>
            </select>
          </label>
          <p className="text-neutral-600">{mode === "crop"
            ? "Drag the handles around what you want to keep. Then choose Arrange to place the cropped page on the paper."
            : "Drag the page to move it, the edges to stretch it, or the round handle to rotate it."}</p>
          <div className="flex flex-wrap gap-2">
            {mode === "arrange" && <button type="button" className={buttonClass} disabled={removed || !pageEdit?.frame} onClick={() => editPage({ ...pageEdit, frame: undefined })}>Reset placement</button>}
            <button type="button" className={buttonClass} disabled={removed || !pageEdit} onClick={() => editPage({})}>Reset page</button>
          </div>
        </div>
      </div>
      <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-neutral-200 px-3 py-2 md:px-5">
        <button type="button" onClick={() => onPrint(undefined, colorType)} className="rounded-lg border border-neutral-800 px-4 py-2 text-sm font-bold">Print original</button>
        <button type="button" onClick={() => onPrint(layout, colorType)} disabled={!hasPagesToPrint || (!removed && (!display || !frame))}
          className="flex items-center gap-2 rounded-lg bg-neutral-900 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
          <Printer size={16} /> Print with layout
        </button>
      </footer>
    </dialog>
  );
}
