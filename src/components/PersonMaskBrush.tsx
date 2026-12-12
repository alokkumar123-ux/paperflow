
"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Eraser, Paintbrush, Undo2 } from "lucide-react";
import { drawPersonCutout, makeMaskCanvas, photoCanvas } from "@/lib/person-background";
import { packPersonMask, personMaskSize } from "@/lib/person-mask";

type Point = { x: number; y: number };
type Surface = { image: ImageBitmap; stencil: ReturnType<typeof photoCanvas>; preview: CanvasRenderingContext2D };
const button = "flex items-center gap-1.5 rounded-lg border border-neutral-300 px-3 py-2 text-sm font-bold hover:bg-neutral-100 disabled:opacity-40";
const checkerboard = "repeating-conic-gradient(#e5e7eb 0% 25%, #fff 0% 50%) 50% / 22px 22px";

export default function PersonMaskBrush({ photo, mask, onClose, onApply }: {
  photo: Blob;
  mask: string;
  onClose: () => void;
  onApply: (value: { mask: string; url: string }) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const surface = useRef<Surface | null>(null);
  const stroke = useRef<{ pointer: number; point: Point } | null>(null);
  const history = useRef<ImageData[]>([]);
  const [brush, setBrush] = useState<"erase" | "restore">("erase");
  const [size, setSize] = useState(26);
  const [aspect, setAspect] = useState(0);
  const [error, setError] = useState("");
  const [canUndo, setCanUndo] = useState(false);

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
        const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
        view.width = Math.max(1, Math.round(image.width * scale));
        view.height = Math.max(1, Math.round(image.height * scale));
        const stencil = photoCanvas(personMaskSize, personMaskSize);
        const stored = makeMaskCanvas(mask);
        stencil.context.drawImage(stored.element, 0, 0, personMaskSize, personMaskSize);
        drawPersonCutout(preview, image, stencil.element);
        surface.current = { image, stencil, preview };
        setAspect(image.width / image.height);
        image = undefined; // The editor now owns the image.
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
  }, [photo, mask]);

  function paint(event: PointerEvent<HTMLCanvasElement>, previous?: Point) {
    const active = surface.current;
    if (!active) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const point = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    const { context, element } = active.stencil;
    context.save();
    context.scale(element.width / bounds.width, element.height / bounds.height);
    context.globalCompositeOperation = brush === "erase" ? "destination-out" : "source-over";
    context.fillStyle = context.strokeStyle = "#fff";
    context.lineWidth = size;
    context.lineCap = "round";
    context.beginPath();
    if (previous) {
      context.moveTo(previous.x, previous.y);
      context.lineTo(point.x, point.y);
      context.stroke();
    } else {
      context.arc(point.x, point.y, size / 2, 0, 2 * Math.PI);
      context.fill();
    }
    context.restore();
    drawPersonCutout(active.preview, active.image, element);
    stroke.current = { pointer: event.pointerId, point };
  }

  function beginStroke(event: PointerEvent<HTMLCanvasElement>) {
    const active = surface.current;
    if (event.button !== 0 || !active || stroke.current) return;
    const { context, element } = active.stencil;
    history.current.push(context.getImageData(0, 0, element.width, element.height));
    if (history.current.length > 20) history.current.shift();
    setCanUndo(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    paint(event);
  }

  function undo() {
    const active = surface.current;
    const snapshot = history.current.pop();
    if (!active || !snapshot) return;
    active.stencil.context.putImageData(snapshot, 0, 0);
    drawPersonCutout(active.preview, active.image, active.stencil.element);
    setCanUndo(history.current.length > 0);
  }

  function apply() {
    const active = surface.current;
    if (!active) return;
    const pixels = active.stencil.context.getImageData(0, 0, personMaskSize, personMaskSize).data;
    const alpha = Uint8Array.from({ length: personMaskSize ** 2 }, (_, index) => pixels[index * 4 + 3]);
    const result = packPersonMask(alpha);
    drawPersonCutout(active.preview, active.image, makeMaskCanvas(result).element);
    onApply({ mask: result, url: active.preview.canvas.toDataURL("image/png") });
  }

  return (
    <dialog ref={dialog} aria-labelledby="person-mask-title"
      onCancel={(event) => { event.preventDefault(); event.stopPropagation(); onClose(); }}
      className="m-auto max-h-[94dvh] w-[min(850px,calc(100%-24px))] flex-col overflow-auto rounded-xl border-2 border-neutral-900 bg-white p-0 text-neutral-900 backdrop:bg-black/65 open:flex">
      <header className="border-b border-neutral-200 px-4 py-3">
        <h2 id="person-mask-title" className="text-lg font-black">Refine background</h2>
        <p className="mt-1 text-sm text-neutral-600">Brush over leftover background to erase it. Choose Restore to bring back part of the photo.</p>
      </header>
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <button type="button" className={button + (brush === "erase" ? " border-sky-500 bg-sky-50" : "")}
          aria-pressed={brush === "erase"} onClick={() => setBrush("erase")}><Eraser size={16} /> Erase</button>
        <button type="button" className={button + (brush === "restore" ? " border-sky-500 bg-sky-50" : "")}
          aria-pressed={brush === "restore"} onClick={() => setBrush("restore")}><Paintbrush size={16} /> Restore</button>
        <label className="flex items-center gap-2 px-2 text-sm font-bold">
          Brush size <input type="range" min={6} max={90} value={size} onChange={(event) => setSize(Number(event.target.value))} />
        </label>
        <button type="button" className={button} onClick={undo} disabled={!canUndo}><Undo2 size={16} /> Undo stroke</button>
      </div>
      <div className="grid min-h-32 place-items-center bg-neutral-100 p-2">
        {!aspect && <p className="p-4 text-sm text-neutral-600" role={error ? "alert" : "status"}>{error || "Opening photo…"}</p>}
        <canvas ref={canvas} aria-label="Photo background brush" className="h-auto max-w-full touch-none cursor-crosshair"
          hidden={!aspect} style={{ width: aspect ? "min(100%, " + (68 * aspect) + "dvh)" : undefined, background: checkerboard }}
          onPointerDown={beginStroke}
          onPointerMove={(event) => {
            if (stroke.current?.pointer === event.pointerId) paint(event, stroke.current.point);
          }}
          onLostPointerCapture={(event) => {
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
