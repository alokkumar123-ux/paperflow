
"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ClipboardPaste, Copy, Loader2, Printer, RotateCcw, RotateCw, Trash2, Undo2, X } from "lucide-react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import PrintLayoutSelection from "@/components/PrintLayoutSelection";
import PersonMaskBrush from "@/components/PersonMaskBrush";
import PhotoBackgroundTools from "@/components/PhotoBackgroundTools";
import { runCutoutWorker } from "@/lib/cutout-client";
import { type CutoutMode, type CutoutProgress } from "@/lib/cutout-models";
import { encodePhotoBackground, photoDataUrl, preparePhoto } from "@/lib/photo-export-client";
import { authFetch } from "@/lib/auth-fetch";
import { centreRotatedFrame, centredFrame, fullPage, initialPrintLayout, margin, maxPageCopies, paperGeometry, paperSizes, rotatedPage, type PageCopy, type PageEdit, type PageRect, type PrintLayout } from "@/lib/print-layout";
import type { PrintOptions } from "@/lib/print-options";
import { getSelectedPageNumbers } from "@/lib/utils";

interface Props {
  orderId?: string;
  localFiles?: { file: File; pageRange: string }[];
  savedLayout?: PrintLayout;
  reviewFiles?: boolean;
  checkoutAfterReview?: boolean;
  ticketNumber: string;
  files: string[];
  initialIndex: number;
  jobSummary: string;
  orderColor: PrintOptions["colorType"];
  onClose: () => void;
  onPrint: (layout: PrintLayout | undefined, colorType: PrintOptions["colorType"]) => void;
}

type Preview = { url: string; width: number; height: number; blob?: Blob };
type Source = { index: number; pages: number[] } & ({ pdf: PDFDocumentProxy } | { image: Preview });
const selectClass = "mt-1 block w-full rounded-lg border border-neutral-400 bg-white p-2 font-normal";
const buttonClass = "rounded-lg border border-neutral-400 px-3 py-2 font-bold hover:bg-neutral-100 disabled:opacity-40";

function normalizeAngle(angle: number) {
  return ((angle + 180) % 360 + 360) % 360 - 180;
}

function pagePreviewKey(file: number, page: number) {
  return file + ":" + page;
}

function layoutArtwork(source: Preview, crop: PageRect, frame: PageRect, rotation: number, paper: { width: number; height: number }, colorClass: string) {
  let transform: string | undefined;
  if (rotation) {
    const width = source.width * crop.width, height = source.height * crop.height;
    const bounds = rotatedPage(width, height, rotation);
    const aspect = (paper.width - 2 * margin) * frame.width / ((paper.height - 2 * margin) * frame.height);
    transform = "matrix(" + [
      bounds.cos * width / bounds.width, bounds.sin * width / bounds.height / aspect,
      -bounds.sin * height / bounds.width * aspect, bounds.cos * height / bounds.height, 0, 0,
    ].join(",") + ")";
  }
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" style={{ transform }}>
      <img src={source.url} alt="" draggable={false} className={"absolute max-w-none" + colorClass}
        style={{ left: (-100 * crop.x / crop.width) + "%", top: (-100 * crop.y / crop.height) + "%",
          width: (100 / crop.width) + "%", height: (100 / crop.height) + "%" }} />
    </div>
  );
}

export default function PrintLayoutDialog({ orderId, localFiles, savedLayout, reviewFiles, checkoutAfterReview, ticketNumber, files, initialIndex, jobSummary, orderColor, onClose, onPrint }: Props) {
  const [layout, setLayout] = useState(savedLayout ?? initialPrintLayout);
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
  const [clipboard, setClipboard] = useState<PageCopy>();
  const [selectedCopy, setSelectedCopy] = useState<number | null>(null);
  const [clipboardStatus, setClipboardStatus] = useState("");
  const [cutouts, setCutouts] = useState<Record<number, { mask: string; url: string; automatic: string; model: string }>>({});
  const [processingBackground, setProcessingBackground] = useState(false);
  const [backgroundError, setBackgroundError] = useState("");
  const [cutoutProgress, setCutoutProgress] = useState<CutoutProgress>();
  const [cutoutNotice, setCutoutNotice] = useState("");
  const [cutoutMode, setCutoutMode] = useState<CutoutMode>("hd");
  const [comparePhoto, setComparePhoto] = useState<number>();
  const currentCutout = useRef<AbortController | null>(null);
  const [refinement, setRefinement] = useState<{ file: number; photo: Blob; mask: string; automatic: string }>();
  const copyPreviews = useRef(new Map<string, Preview>());
  const dialog = useRef<HTMLDialogElement>(null);
  const area = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!localFiles || !savedLayout?.backgroundMasks || !Object.keys(savedLayout.backgroundMasks).length) return;
    let active = true;
    setProcessingBackground(true);
    async function restorePreviews() {
      const restored: typeof cutouts = {};
      for (const [fileIndex, mask] of Object.entries(savedLayout?.backgroundMasks ?? {})) {
        if (!active) return;
        const index = Number(fileIndex);
        const source = localFiles?.[index];
        if (!source) continue;
        const preview = await preparePhoto(source.file, mask, savedLayout?.photoBackgrounds?.[index] ?? "", "image/png", 1600);
        restored[index] = { mask, url: await photoDataUrl(preview), automatic: mask, model: "" };
      }
      if (active) setCutouts(restored);
    }
    void restorePreviews()
      .catch(() => { if (active) setBackgroundError("Couldn’t restore the edited photo preview. Reopen the layout to try again."); })
      .finally(() => { if (active) setProcessingBackground(false); });
    return () => { active = false; };
  }, [localFiles, savedLayout]);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    const previews = copyPreviews.current;
    return () => {
      element?.close();
      currentCutout.current?.abort();
      for (const copy of previews.values()) {
        if (copy.blob) URL.revokeObjectURL(copy.url);
      }
      previews.clear();
    };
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
        const local = localFiles?.[index];
        const result = local ? new Response(local.file, { headers: {
          "Content-Type": local.file.type, "X-PaperFlow-Page-Range": encodeURIComponent(local.pageRange),
        } }) : await authFetch("/api/print/layout", {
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
              url: imageUrl, blob, width: image.naturalWidth * pointsPerPixel, height: image.naturalHeight * pointsPerPixel,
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
  }, [index, localFiles, orderId]);

  const lastReviewFile = index === files.length - 1;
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
        // Render PDFs on white paper before applying the preview color filter.
        render = page.render({ canvas, viewport, background: "#ffffff" });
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
  const copies = pageEdit?.copies ?? [];
  const activeCopy = selectedCopy === null ? undefined : copies[selectedCopy];
  const activeRotation = activeCopy?.rotation ?? (activeCopy ? 0 : rotation);
  const backgroundFile = activeCopy?.file ?? index;
  const photo = activeCopy ? copyPreviews.current.get(pagePreviewKey(activeCopy.file, activeCopy.page))?.blob : display?.blob;
  const backgroundMask = layout.backgroundMasks?.[backgroundFile];
  const photoBackground = layout.photoBackgrounds?.[backgroundFile] ?? "";
  const photoFrame = activeCopy?.frame ?? frame;
  const printableMm = { width: (paper.width - 2 * margin) * 25.4 / 72, height: (paper.height - 2 * margin) * 25.4 / 72 };
  const canCopy = !!(display && number && !removed && (activeCopy || frame));
  const totalCopies = Object.values(layout.edits ?? {}).reduce((total, pages) =>
    total + Object.values(pages).reduce((count, edit) => count + (edit.copies?.length ?? 0), 0), 0);
  const canPaste = !!(clipboard && number && display && !removed && totalCopies < maxPageCopies);
  const boardWidth = mode === "crop" && display ? display.width : paper.width;
  const boardHeight = mode === "crop" && display ? display.height : paper.height;
  const previewColor = colorType === "grayscale" ? " grayscale" : "";

  function withCutout(source: Preview, fileIndex: number): Preview {
    const cutout = layout.backgroundMasks?.[fileIndex] && cutouts[fileIndex];
    return cutout && comparePhoto !== fileIndex ? { ...source, url: cutout.url } : source;
  }

  function restoreBackground(fileIndex: number) {
    setLayout((current) => {
      const backgroundMasks = { ...current.backgroundMasks };
      delete backgroundMasks[fileIndex];
      const photoBackgrounds = { ...current.photoBackgrounds };
      delete photoBackgrounds[fileIndex];
      return { ...current, backgroundMasks, photoBackgrounds };
    });
    setBackgroundError("");
  }

  async function saveCutout(fileIndex: number, input: Blob, mask: string, background: string,
    automatic: string, model: string, signal?: AbortSignal) {
    const otherMasks = Object.entries(layout.backgroundMasks ?? {}).reduce((sum, [file, data]) =>
      sum + (Number(file) === fileIndex ? 0 : data.length), 0);
    if (otherMasks + mask.length > 440_000) throw new Error("This order has reached its cutout size limit.");
    const preview = await preparePhoto(input, mask, background, "image/png", 1600);
    const url = await photoDataUrl(preview);
    signal?.throwIfAborted();
    setCutouts((current) => ({ ...current, [fileIndex]: { mask, url, automatic, model } }));
    setLayout((current) => {
      const photoBackgrounds = { ...current.photoBackgrounds };
      if (background) photoBackgrounds[fileIndex] = background;
      else delete photoBackgrounds[fileIndex];
      return { ...current, photoBackgrounds, backgroundMasks: { ...current.backgroundMasks, [fileIndex]: mask } };
    });
    setComparePhoto(undefined);
  }

  async function runBackgroundRemoval() {
    if (!photo || processingBackground) return;
    const controller = new AbortController();
    currentCutout.current = controller;
    const { signal } = controller;
    setProcessingBackground(true);
    setBackgroundError("");
    setCutoutNotice("");
    setCutoutProgress({ text: "Preparing photo" });
    try {
      let mask: string | undefined;
      let model = "MediaPipe · Quick";
      if (cutoutMode === "hd") {
        try {
          const result = await runCutoutWorker(photo, signal, (progress, notice) => {
            setCutoutProgress(progress);
            if (notice) setCutoutNotice(notice);
          });
          mask = result.mask;
          model = result.model;
          if (result.notice) setCutoutNotice(result.notice);
        } catch (error) {
          signal.throwIfAborted();
          const detail = error instanceof Error ? error.message : "The selected model failed.";
          setCutoutNotice("HD is unavailable. Using Quick. " + detail);
        }
      }
      signal.throwIfAborted();
      if (!mask) {
        setCutoutProgress({ text: "Initializing Quick background removal" });
        const { removePersonBackground } = await import("@/lib/person-background");
        mask = await removePersonBackground(photo);
      }
      signal.throwIfAborted();
      setCutoutProgress({ text: "Preparing the cutout preview" });
      await saveCutout(backgroundFile, photo, mask, photoBackground, mask, model, signal);
    } catch (error) {
      if (!signal.aborted) setBackgroundError(error instanceof Error ? error.message : "Could not remove the photo's background.");
    } finally {
      currentCutout.current = null;
      setProcessingBackground(false);
      setCutoutProgress(undefined);
    }
  }

  async function photoAction(action: () => Promise<void>, text: string) {
    if (processingBackground) return;
    setProcessingBackground(true);
    setCutoutProgress({ text });
    setBackgroundError("");
    try { await action(); }
    catch (error) { setBackgroundError(error instanceof Error ? error.message : "The photo could not be prepared."); }
    finally {
      setProcessingBackground(false);
      setCutoutProgress(undefined);
    }
  }

  async function changePhotoBackground(background: string | File) {
    if (!photo || !backgroundMask) return;
    const result = cutouts[backgroundFile];
    await photoAction(async () => {
      const value = typeof background === "string" ? background : await encodePhotoBackground(background);
      const otherBytes = Object.entries(layout.photoBackgrounds ?? {}).reduce((sum, [file, data]) =>
        sum + (Number(file) === backgroundFile ? 0 : data.length), 0);
      if (otherBytes + value.length > 180_000) throw new Error("The combined custom backgrounds are too large. Choose a smaller image.");
      await saveCutout(backgroundFile, photo, backgroundMask, value, result?.automatic ?? backgroundMask, result?.model ?? "");
    }, "Preparing replacement background");
  }

  async function exportPhoto(format: "image/png" | "image/jpeg") {
    if (!photo || !backgroundMask) return;
    await photoAction(async () => {
      const blob = await preparePhoto(photo, backgroundMask, photoBackground, format);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = (files[backgroundFile] ?? "Photo").replace(/\.[^.]+$/, "") + "-cutout." + (format === "image/png" ? "png" : "jpg");
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 15_000);
    }, "Preparing original-resolution export");
  }

  function editPage(edit: PageEdit) {
    if (!number) return;
    setLayout((current) => {
      const pages = { ...current.edits?.[index] };
      if (edit.crop || edit.frame || edit.rotation || edit.removed || edit.copies?.length) pages[number] = edit;
      else delete pages[number];
      return { ...current, edits: { ...current.edits, [index]: pages } };
    });
  }

  function togglePageRemoval() {
    const { removed, ...edit } = pageEdit ?? {};
    editPage({ ...edit, ...(removed ? {} : { removed: true }) });
  }

  function editCopy(copyIndex: number, change: Partial<PageCopy>) {
    editPage({ ...pageEdit, copies: copies.map((copy, i) => i === copyIndex ? { ...copy, ...change } : copy) });
  }

  function copySelection() {
    if (!canCopy || !display || !number) return;
    if (activeCopy) {
      setClipboard(activeCopy);
    } else if (frame) {
      const key = pagePreviewKey(index, number);
      if (!copyPreviews.current.has(key)) {
        copyPreviews.current.set(key, display.blob ? { ...display, url: URL.createObjectURL(display.blob) } : display);
      }
      setClipboard({ file: index, page: number, crop, frame, rotation: rotation || undefined });
    }
    setClipboardStatus("Copied. Choose a page and select Paste.");
  }

  function pasteSelection() {
    if (!canPaste || !clipboard) return;
    const copied = clipboard.frame;
    // Offset the copy so it can be seen immediately, including when the source fills the sheet.
    const factor = Math.min(1, 0.94 / copied.width, 0.94 / copied.height);
    const width = copied.width * factor, height = copied.height * factor;
    const offset = (start: number, size: number) => start + size + 0.035 <= 1 ? start + 0.035 : Math.max(0, start - 0.035);
    const x = offset(copied.x, width), y = offset(copied.y, height);
    editPage({ ...pageEdit, copies: [...copies, { ...clipboard, frame: { x, y, width, height } }] });
    setSelectedCopy(copies.length);
    setMode("arrange");
    setClipboardStatus("Pasted. Move or resize the selected copy.");
  }

  function removeCopy() {
    editPage({ ...pageEdit, copies: copies.filter((_, i) => i !== selectedCopy) });
    setSelectedCopy(null);
  }

  function setPhotoDimension(axis: "width" | "height", value: string) {
    const mm = Number(value);
    if (!photoFrame || !Number.isFinite(mm) || mm <= 0) return;
    const length = Math.min(1, Math.max(1, mm) / printableMm[axis]);
    const next = { ...photoFrame, [axis]: length };
    next.x = Math.min(next.x, 1 - next.width);
    next.y = Math.min(next.y, 1 - next.height);
    if (selectedCopy !== null && activeCopy) editCopy(selectedCopy, { frame: next });
    else editPage({ ...pageEdit, frame: next });
  }

  function rotateCopy(copyIndex: number, copy: PageCopy, source: Preview, degrees: number) {
    const current = copy.rotation ?? 0;
    const rotation = normalizeAngle(current + degrees);
    const width = source.width * copy.crop.width, height = source.height * copy.crop.height;
    const before = rotatedPage(width, height, current), after = rotatedPage(width, height, rotation);
    editCopy(copyIndex, { rotation: rotation || undefined, frame: centreRotatedFrame(copy.frame, after.width / before.width, after.height / before.height) });
  }

  function rotateSelection(degrees: number) {
    if (!activeCopy || selectedCopy === null) {
      rotatePage(degrees);
      return;
    }
    const source = copyPreviews.current.get(pagePreviewKey(activeCopy.file, activeCopy.page));
    if (source) rotateCopy(selectedCopy, activeCopy, source, degrees);
  }

  function rotatePage(degrees: number) {
    if (!display || removed) return;
    const nextRotation = normalizeAngle(rotation + degrees);
    const nextBounds = rotatedPage(cropWidth, cropHeight, nextRotation);
    const nextFrame = pageEdit?.frame && centreRotatedFrame(pageEdit.frame, nextBounds.width / bounds.width, nextBounds.height / bounds.height);
    editPage({ ...pageEdit, rotation: nextRotation || undefined, frame: nextFrame });
    setMode("arrange");
  }

  function switchPage(next: number) {
    setPosition(next);
    setSelectedCopy(null);
    setBackgroundError("");
    setCutoutNotice("");
    setComparePhoto(undefined);
  }

  function switchFile(next: number) {
    setFileError("");
    setPageError("");
    setIndex(next);
    if (reviewFiles) setMode("arrange");
    switchPage(0);
  }

  useEffect(() => {
    function handleClipboardKey(event: KeyboardEvent) {
      if (refinement || !dialog.current?.open || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key === "c" && canCopy) {
        event.preventDefault();
        copySelection();
      } else if (key === "v" && canPaste) {
        event.preventDefault();
        pasteSelection();
      }
    }

    document.addEventListener("keydown", handleClipboardKey);
    return () => document.removeEventListener("keydown", handleClipboardKey);
  });

  return (
    <dialog ref={dialog} aria-labelledby="print-layout-title" onCancel={onClose}
      className="m-auto h-[calc(100dvh-16px)] max-h-none w-[calc(100%-16px)] max-w-none flex-col overflow-hidden rounded-xl border-2 border-black bg-white p-0 text-neutral-900 shadow-[4px_4px_0px_#191919] backdrop:bg-black/60 open:flex">
      <header className="flex shrink-0 items-center justify-between gap-4 border-b border-neutral-200 px-4 py-2 md:px-5">
        <div>
          <h2 id="print-layout-title" className="text-lg font-black">Print layout</h2>
          <p className="mt-1 text-sm text-neutral-600">{ticketNumber} · {jobSummary}</p>
          {reviewFiles && (
            <p role="status" className="mt-1 break-all text-sm font-bold">File {index + 1} of {files.length} · {files[index]}</p>
          )}
        </div>
        <button type="button" aria-label="Close print layout" onClick={onClose} className="rounded p-2 hover:bg-neutral-100"><X size={18} /></button>
      </header>
      <div className="grid min-h-0 flex-1 gap-3 overflow-y-auto p-3 md:grid-cols-[minmax(0,1fr)_258px] md:grid-rows-[minmax(0,1fr)] md:overflow-hidden">
        <div className="flex min-w-0 flex-col gap-2 md:min-h-0">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-sm">
            <div className="flex gap-1 rounded-lg bg-neutral-100 p-1" role="group" aria-label="Editing tool">
              {(["crop", "arrange"] as const).map((tool) => (
                <button key={tool} type="button" aria-pressed={mode === tool} onClick={() => { setMode(tool); if (tool === "crop") setSelectedCopy(null); }}
                  className={"rounded-md px-3 py-1.5 font-bold " + (mode === tool ? "bg-neutral-900 text-white" : "hover:bg-neutral-200")}>{tool === "crop" ? "Crop" : "Arrange"}</button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div role="group" aria-label="Copy and paste" className="flex items-center gap-1">
                <button type="button" disabled={!canCopy} onClick={copySelection} className={buttonClass + " flex items-center gap-1"}><Copy size={15} /> Copy</button>
                <button type="button" disabled={!canPaste} onClick={pasteSelection} className={buttonClass + " flex items-center gap-1"}><ClipboardPaste size={15} /> Paste</button>
              </div>
              <span className="sr-only" role="status">{clipboardStatus}</span>
              <div role="group" aria-label="Page rotation" className="flex items-center gap-1">
                <button type="button" title="Rotate page left 90°" aria-label="Rotate page left 90 degrees"
                  className={buttonClass} disabled={!display || removed} onClick={() => rotateSelection(-90)}><RotateCcw size={16} /></button>
                <output aria-label="Page angle" className="min-w-[3.5em] text-center tabular-nums">{activeRotation}°</output>
                <button type="button" title="Rotate page right 90°" aria-label="Rotate page right 90 degrees"
                  className={buttonClass} disabled={!display || removed} onClick={() => rotateSelection(90)}><RotateCw size={16} /></button>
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
                      <img src={withCutout(display, index).url} alt="" draggable={false} className={"pointer-events-none absolute inset-0 size-full" + previewColor} />
                      <PrintLayoutSelection area={area} rect={crop} label="crop area" shade onChange={(next) => editPage({ ...pageEdit, crop: next })} />
                    </div>
                  ) : (
                    <div ref={area} className="absolute outline outline-dashed outline-neutral-300" key={"arrange-" + index + "-" + number}
                      style={{ inset: (100 * margin / paper.height) + "% " + (100 * margin / paper.width) + "%" }}>
                      {frame ? (
                        <PrintLayoutSelection area={area} rect={frame} label="page on paper" onRotate={rotatePage}
                          selected={selectedCopy === null} onSelect={() => setSelectedCopy(null)}
                          onChange={(next) => editPage({ ...pageEdit, frame: next })}>
                          {layoutArtwork(withCutout(display, index), crop, frame, rotation, paper, previewColor)}
                        </PrintLayoutSelection>
                      ) : (
                        <p role="alert" className="p-4 text-center text-sm">This page is too large at actual size. Choose Fit and center or crop the page.</p>
                      )}
                      {copies.map((copy, copyIndex) => {
                        const source = copyPreviews.current.get(pagePreviewKey(copy.file, copy.page));
                        if (!source) return null;
                        return (
                          <PrintLayoutSelection key={copyIndex} area={area} rect={copy.frame} label={"copy " + (copyIndex + 1)}
                            selected={selectedCopy === copyIndex} onSelect={() => setSelectedCopy(copyIndex)}
                            onChange={(next) => editCopy(copyIndex, { frame: next })}
                            onRotate={(delta) => rotateCopy(copyIndex, copy, source, delta)}>
                            {layoutArtwork(withCutout(source, copy.file), copy.crop, copy.frame, copy.rotation ?? 0, paper, previewColor)}
                          </PrintLayoutSelection>
                        );
                      })}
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
          {!reviewFiles && files.length > 1 && <label className="block font-bold">File
            <select value={index} onChange={(event) => switchFile(Number(event.target.value))} className={selectClass}>
              {files.map((name, i) => <option key={i} value={i}>{name}</option>)}
            </select>
          </label>}
          {active && <div>
            <label htmlFor="layout-page" className="block font-bold">Page</label>
            <div className="mt-1 flex items-stretch gap-1">
              <button type="button" aria-label="Previous page" className={buttonClass} disabled={position === 0} onClick={() => switchPage(position - 1)}><ChevronLeft size={16} /></button>
              <select id="layout-page" value={position} onChange={(event) => switchPage(Number(event.target.value))}
                className="min-w-0 flex-1 rounded-lg border border-neutral-400 bg-white p-2">
                {active.pages.map((page, i) => {
                  const edit = layout.edits?.[index]?.[page];
                  return <option key={page} value={i}>Page {page}{edit?.removed ? " · Removed" : edit || layout.backgroundMasks?.[index] ? " · Edited" : ""}</option>;
                })}
              </select>
              <button type="button" aria-label="Next page" className={buttonClass} disabled={position >= active.pages.length - 1} onClick={() => switchPage(position + 1)}><ChevronRight size={16} /></button>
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
            <label className="font-bold">Orientation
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
          {mode === "arrange" && !removed && copies.length > 0 && (
            <div className="flex items-end gap-2">
              <label className="min-w-0 flex-1 font-bold">Content on page
                <select value={selectedCopy ?? -1} className={selectClass} onChange={(event) => {
                  const next = Number(event.target.value);
                  setSelectedCopy(next < 0 ? null : next);
                }}>
                  <option value={-1}>Original page</option>
                  {copies.map((_, i) => <option key={i} value={i}>Copy {i + 1}</option>)}
                </select>
              </label>
              <button type="button" aria-label="Remove selected copy" title="Remove selected copy" disabled={!activeCopy}
                onClick={removeCopy} className={buttonClass + " text-red-700"}><Trash2 size={16} /></button>
            </div>
          )}
          {photo && !removed && photoFrame && mode === "arrange" && (
            <fieldset className="grid grid-cols-2 gap-2">
              <legend className="font-bold">Photo size on paper</legend>
              {(["width", "height"] as const).map((axis) => {
                const mm = Math.round(photoFrame[axis] * printableMm[axis] * 10) / 10;
                return <label className="capitalize" key={axis}>{axis} (mm)
                  <input key={mm} type="number" min={1} step={0.1} max={printableMm[axis]}
                    defaultValue={mm} onBlur={(event) => {
                      setPhotoDimension(axis, event.target.value);
                      event.target.value = String(Math.round(Math.min(printableMm[axis], Math.max(1, Number(event.target.value) || mm)) * 10) / 10);
                    }}
                    onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} className={selectClass} />
                </label>;
              })}
            </fieldset>
          )}
          {photo && !removed && (
            <PhotoBackgroundTools mode={cutoutMode} active={!!backgroundMask} comparing={comparePhoto === backgroundFile}
              busy={processingBackground} progress={cutoutProgress} cancellable={!!currentCutout.current}
              notice={cutoutNotice} error={backgroundError} background={photoBackground} model={cutouts[backgroundFile]?.model}
              onMode={setCutoutMode} onRun={() => void runBackgroundRemoval()} onCancel={() => currentCutout.current?.abort()}
              onCompare={() => setComparePhoto(comparePhoto === backgroundFile ? undefined : backgroundFile)}
              onBackground={(color) => void changePhotoBackground(color)} onImage={(file) => void changePhotoBackground(file)}
              onExport={(format) => void exportPhoto(format)}
              onOriginal={() => { restoreBackground(backgroundFile); setComparePhoto(undefined); }}
              onRefine={() => {
                if (backgroundMask) setRefinement({ file: backgroundFile, photo, mask: backgroundMask,
                  automatic: cutouts[backgroundFile]?.automatic ?? backgroundMask });
              }} />
          )}
          <p className="text-neutral-600">{mode === "crop"
            ? "Drag the handles around what you want to keep. Then choose Arrange to place the cropped page on the paper."
            : "Drag the page to move it, the edges to stretch it, or the round handle to rotate it."}</p>
          <div className="flex flex-wrap gap-2">
            {mode === "arrange" && <button type="button" className={buttonClass} disabled={removed || !!activeCopy || !pageEdit?.frame} onClick={() => editPage({ ...pageEdit, frame: undefined })}>Reset placement</button>}
            <button type="button" className={buttonClass} disabled={removed || processingBackground || (!pageEdit && !layout.backgroundMasks?.[index])} onClick={() => {
              editPage({});
              if (layout.backgroundMasks?.[index]) restoreBackground(index);
              setSelectedCopy(null);
            }}>Reset page</button>
          </div>
        </div>
      </div>
      <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-neutral-200 px-3 py-2 md:px-5">
        {reviewFiles ? index > 0 && (
          <button type="button" disabled={processingBackground} onClick={() => switchFile(index - 1)} className={buttonClass}>Previous file</button>
        ) : (
          <button type="button" onClick={() => onPrint(undefined, colorType)} className="rounded-lg border border-neutral-800 px-4 py-2 text-sm font-bold">{localFiles ? "Use original" : "Print original"}</button>
        )}
        <button type="button" onClick={() => {
          if (reviewFiles && !lastReviewFile) switchFile(index + 1);
          else onPrint(layout, colorType);
        }} disabled={processingBackground || (!removed && (!display || !frame)) ||
          (reviewFiles ? !!error || !active || (!hasPagesToPrint && lastReviewFile) : !hasPagesToPrint)}
          className="flex items-center gap-2 rounded-lg bg-neutral-900 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
          {!reviewFiles && !localFiles && <Printer size={16} />}
          {reviewFiles && !lastReviewFile ? "Save & next file" : checkoutAfterReview ? "Save & continue to payment" : localFiles ? "Save layout" : "Print with layout"}
        </button>
      </footer>
      {refinement && (
        <PersonMaskBrush photo={refinement.photo} mask={refinement.mask} automatic={refinement.automatic}
          onClose={() => setRefinement(undefined)} onApply={(mask) => {
            setRefinement(undefined);
            void photoAction(() => saveCutout(refinement.file, refinement.photo, mask,
              layout.photoBackgrounds?.[refinement.file] ?? "", refinement.automatic, cutouts[refinement.file]?.model ?? ""),
              "Preparing refined cutout");
          }} />
      )}
    </dialog>
  );
}
