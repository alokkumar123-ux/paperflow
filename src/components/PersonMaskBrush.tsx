
"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Eye, Eraser, Hand, Paintbrush, Redo2, Undo2 } from "lucide-react";
import { drawPersonCutout, makeMaskCanvas, photoCanvas } from "@/lib/person-background";
import { maskSize, packHdMask, packPersonMask, personMaskSize } from "@/lib/person-mask";

type Point = { x: number; y: number };
type Surface = {
  image: ImageBitmap;
  stencil: ReturnType<typeof photoCanvas>;
  layer: ReturnType<typeof photoCanvas>;
  preview: CanvasRenderingContext2D;
};
type Stroke = { pointer: number; point: Point; start: ImageData };
type Pan = { pointer: number; origin: Point; scroll: Point };
const button = "flex items-center gap-1.5 rounded-lg border border-neutral-300 px-3 py-2 text-sm font-bold hover:bg-neutral-100 disabled:opacity-40";
const selected = " border-sky-500 bg-sky-50";
const checkerboard = "repeating-conic-gradient(#e5e7eb 0% 25%, #fff 0% 50%) 50% / 22px 22px";

export default function PersonMaskBrush({ photo, mask, automatic, onClose, onApply }: {
  photo: Blob;
  mask: string;
  automatic: string;
  onClose: () => void;
  onApply: (mask: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const surface = useRef<Surface | null>(null);
  const stroke = useRef<Stroke | null>(null);
  const pan = useRef<Pan | null>(null);
  const undoHistory = useRef<ImageData[]>([]);
  const redoHistory = useRef<ImageData[]>([]);
  const [tool, setTool] = useState<"erase" | "restore" | "pan">("erase");
  const [size, setSize] = useState(26);
  const [hardness, setHardness] = useState(85);
  const [opacity, setOpacity] = useState(100);
  const [zoom, setZoom] = useState(1);
  const [comparing, setComparing] = useState(false);
  const [aspect, setAspect] = useState(0);
  const [error, setError] = useState("");
  const [history, setHistory] = useState({ undo: 0, redo: 0 });
  const resolution = Math.max(personMaskSize, maskSize(mask));

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let image: ImageBitmap | undefined;
      try {
        image = await createImageBitmap(photo);
        if (cancelled) return;
        const view = canvas.current;
        const preview = view?.getContext("2d");
        if (!view || !preview) throw new Error("The photo preview is unavailable.");
        const scale = Math.min(1, 1200 / Math.max(image.width, image.height));
        view.width = Math.max(1, Math.round(image.width * scale));
        view.height = Math.max(1, Math.round(image.height * scale));
        const stencil = photoCanvas(resolution, resolution);
        const layer = photoCanvas(resolution, resolution);
        stencil.context.drawImage(makeMaskCanvas(mask).element, 0, 0, resolution, resolution);
        drawPersonCutout(preview, image, stencil.element);
        surface.current = { image, stencil, layer, preview };
        setAspect(image.width / image.height);
        image = undefined;
      } catch {
        if (!cancelled) setError("Could not open the edge editor for this photo.");
      } finally {
        image?.close();
      }
    })();
    return () => {
      cancelled = true;
      surface.current?.image.close();
      surface.current = null;
    };
  }, [photo, mask, resolution]);

  function showSurface(original = comparing) {
    const active = surface.current;
    if (!active) return;
    if (original) {
      const { width, height } = active.preview.canvas;
      active.preview.clearRect(0, 0, width, height);
      active.preview.drawImage(active.image, 0, 0, width, height);
    } else drawPersonCutout(active.preview, active.image, active.stencil.element);
  }

  function snapshot(active: Surface) {
    return active.stencil.context.getImageData(0, 0, resolution, resolution);
  }

  function updateHistory() {
    setHistory({ undo: undoHistory.current.length, redo: redoHistory.current.length });
  }

  function recordEdit(active: Surface) {
    const previous = snapshot(active);
    undoHistory.current.push(previous);
    if (undoHistory.current.length > 16) undoHistory.current.shift();
    redoHistory.current = [];
    updateHistory();
    return previous;
  }

  function paint(event: PointerEvent<HTMLCanvasElement>) {
    const active = surface.current, current = stroke.current;
    if (!active || !current) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const point = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    const radius = size / 2;
    const layer = active.layer.context;
    layer.save();
    layer.scale(resolution / bounds.width, resolution / bounds.height);
    const count = Math.max(1, Math.ceil(Math.hypot(current.point.x - point.x, current.point.y - point.y) / (radius * 0.3)));
    for (let i = 1; i <= count; i++) {
      const x = current.point.x + (point.x - current.point.x) * i / count;
      const y = current.point.y + (point.y - current.point.y) * i / count;
      const feather = layer.createRadialGradient(x, y, radius * Math.min(0.999, hardness / 100), x, y, radius);
      feather.addColorStop(0, "#fff");
      feather.addColorStop(1, "rgba(255,255,255,0)");
      layer.fillStyle = feather;
      layer.fillRect(x - radius, y - radius, size, size);
    }
    layer.restore();

    const { context } = active.stencil;
    context.putImageData(current.start, 0, 0);
    context.save();
    context.globalAlpha = opacity / 100;
    context.globalCompositeOperation = tool === "erase" ? "destination-out" : "source-over";
    context.drawImage(active.layer.element, 0, 0);
    context.restore();
    showSurface(false);
    current.point = point;
  }

  function begin(event: PointerEvent<HTMLCanvasElement>) {
    const active = surface.current;
    if (event.button !== 0 || !active || stroke.current || pan.current) return;
    const view = viewport.current;
    if (tool === "pan" && view) {
      pan.current = { pointer: event.pointerId, origin: { x: event.clientX, y: event.clientY },
        scroll: { x: view.scrollLeft, y: view.scrollTop } };
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (comparing) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    active.layer.context.clearRect(0, 0, resolution, resolution);
    stroke.current = { pointer: event.pointerId, point: { x: event.clientX - bounds.left, y: event.clientY - bounds.top },
      start: recordEdit(active) };
    event.currentTarget.setPointerCapture(event.pointerId);
    paint(event);
  }

  function navigateHistory(direction: "undo" | "redo") {
    const active = surface.current;
    if (!active) return;
    const from = direction === "undo" ? undoHistory.current : redoHistory.current;
    const to = direction === "undo" ? redoHistory.current : undoHistory.current;
    const previous = from.pop();
    if (!previous) return;
    to.push(snapshot(active));
    active.stencil.context.putImageData(previous, 0, 0);
    updateHistory();
    showSurface();
  }

  function reset() {
    const active = surface.current;
    if (!active) return;
    recordEdit(active);
    active.stencil.context.clearRect(0, 0, resolution, resolution);
    active.stencil.context.drawImage(makeMaskCanvas(automatic).element, 0, 0, resolution, resolution);
    showSurface();
  }

  function apply() {
    const active = surface.current;
    if (!active) return;
    const pixels = snapshot(active).data;
    const alpha = Uint8Array.from({ length: resolution ** 2 }, (_, index) => pixels[index * 4 + 3]);
    onApply(resolution > personMaskSize ? packHdMask(alpha) : packPersonMask(alpha));
  }

  return (
    <dialog ref={dialog} aria-labelledby="person-mask-title"
      onCancel={(event) => { event.preventDefault(); event.stopPropagation(); onClose(); }}
      className="m-auto max-h-[94dvh] w-[min(1040px,calc(100%-24px))] flex-col overflow-auto rounded-xl border-2 border-neutral-900 bg-white p-0 text-neutral-900 backdrop:bg-black/65 open:flex">
      <header className="border-b border-neutral-200 px-4 py-3">
        <h2 id="person-mask-title" className="text-lg font-black">Refine background</h2>
        <p className="mt-1 text-sm text-neutral-600">Brush over leftovers to erase them, or restore parts of the original photo.</p>
      </header>
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        {([["erase", "Erase", Eraser], ["restore", "Restore", Paintbrush], ["pan", "Pan", Hand]] as const).map(([key, name, Icon]) => (
          <button type="button" className={button + (tool === key ? selected : "")} aria-pressed={tool === key}
            key={key} onClick={() => setTool(key)}><Icon size={16} /> {name}</button>
        ))}
        <label className="flex items-center gap-2 text-sm font-bold">Zoom
          <select className="rounded border border-neutral-300 px-1.5 py-1" value={zoom} onChange={(event) => setZoom(Number(event.target.value))}>
            <option value={1}>Fit</option><option value={1.5}>150%</option><option value={2}>200%</option><option value={3}>300%</option>
          </select>
        </label>
        <button type="button" className={button} onClick={() => navigateHistory("undo")} disabled={!history.undo}><Undo2 size={16} /> Undo</button>
        <button type="button" className={button} onClick={() => navigateHistory("redo")} disabled={!history.redo}><Redo2 size={16} /> Redo</button>
        <button type="button" className={button} onClick={reset} disabled={!aspect}>Reset mask</button>
        <button type="button" className={button} aria-pressed={comparing} onClick={() => {
          setComparing(!comparing);
          showSurface(!comparing);
        }}><Eye size={16} /> {comparing ? "Show cutout" : "Show original"}</button>
      </div>
      <div className="flex flex-wrap items-center gap-3 px-4 pb-3">
        {([["Size", size, setSize, 6, 120], ["Hardness", hardness, setHardness, 0, 100], ["Opacity", opacity, setOpacity, 1, 100]] as const)
          .map(([name, value, set, min, max]) => (
            <label key={name} className="flex items-center gap-2 text-sm font-bold">
              {name} <input type="range" min={min} max={max} value={value} onChange={(event) => set(Number(event.target.value))} />
            </label>
          ))}
      </div>
      <div ref={viewport} className="min-h-32 overflow-auto bg-neutral-100 p-2" style={{ maxHeight: "64dvh" }}>
        {!aspect && <p className="p-4 text-sm text-neutral-600" role={error ? "alert" : "status"}>{error || "Opening photo…"}</p>}
        <canvas ref={canvas} aria-label="Photo background brush" className={"mx-auto h-auto max-w-none touch-none " + (tool === "pan" ? "cursor-grab" : "cursor-crosshair")}
          hidden={!aspect} style={{ width: aspect ? "min(" + (zoom * 100) + "%, " + (60 * aspect * zoom) + "dvh)" : undefined, background: checkerboard }}
          onPointerDown={begin}
          onPointerMove={(event) => {
            const view = viewport.current, move = pan.current;
            if (view && move?.pointer === event.pointerId) {
              view.scrollLeft = move.scroll.x + move.origin.x - event.clientX;
              view.scrollTop = move.scroll.y + move.origin.y - event.clientY;
            } else if (stroke.current?.pointer === event.pointerId) paint(event);
          }}
          onLostPointerCapture={(event) => {
            if (pan.current?.pointer === event.pointerId) pan.current = null;
            if (stroke.current?.pointer === event.pointerId) stroke.current = null;
          }} />
      </div>
      <footer className="sticky bottom-0 flex justify-end gap-2 border-t border-neutral-200 bg-white p-3">
        <button type="button" onClick={onClose} className={button}>Cancel</button>
        <button type="button" onClick={apply} disabled={!aspect} className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-bold text-white disabled:opacity-40">Apply changes</button>
      </footer>
    </dialog>
  );
}
