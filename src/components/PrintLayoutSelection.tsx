
"use client";

import { useRef, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { RotateCw } from "lucide-react";
import { minPageRectSize, type PageRect } from "@/lib/print-layout";

const handles = [
  ["nw", "left-0 top-0 cursor-nwse-resize", "top left"],
  ["n", "left-1/2 top-0 cursor-ns-resize", "top"],
  ["ne", "left-full top-0 cursor-nesw-resize", "top right"],
  ["e", "left-full top-1/2 cursor-ew-resize", "right"],
  ["se", "left-full top-full cursor-nwse-resize", "bottom right"],
  ["s", "left-1/2 top-full cursor-ns-resize", "bottom"],
  ["sw", "left-0 top-full cursor-nesw-resize", "bottom left"],
  ["w", "left-0 top-1/2 cursor-ew-resize", "left"],
] as const;
type Handle = (typeof handles)[number][0] | "move";

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(value, max));
}

function adjust(rect: PageRect, handle: Handle, dx: number, dy: number): PageRect {
  const { x, y, width, height } = rect;
  if (handle === "move") {
    return { ...rect, x: clamp(x + dx, 0, Math.max(0, 1 - width)), y: clamp(y + dy, 0, Math.max(0, 1 - height)) };
  }

  const right = x + width, bottom = y + height;
  const minimumWidth = Math.min(width, minPageRectSize), minimumHeight = Math.min(height, minPageRectSize);
  const left = handle.includes("w") ? clamp(x + dx, 0, right - minimumWidth) : x;
  const top = handle.includes("n") ? clamp(y + dy, 0, bottom - minimumHeight) : y;
  return {
    x: left, y: top,
    width: (handle.includes("e") ? clamp(right + dx, x + minimumWidth, 1) : right) - left,
    height: (handle.includes("s") ? clamp(bottom + dy, y + minimumHeight, 1) : bottom) - top,
  };
}

export default function PrintLayoutSelection({ area, rect, label, shade, selected = true, onSelect, onChange, onRotate, children }: {
  area: RefObject<HTMLDivElement | null>;
  rect: PageRect;
  label: string;
  shade?: boolean;
  selected?: boolean;
  onSelect?: () => void;
  onChange: (rect: PageRect) => void;
  onRotate?: (degrees: number) => void;
  children?: ReactNode;
}) {
  const drag = useRef<{ id: number; rect: PageRect; handle: Handle; x: number; y: number; width: number; height: number } | null>(null);

  const rotationDrag = useRef<{ id: number; x: number; y: number; start: number; apply: (degrees: number) => void } | null>(null);

  function beginRotation(event: PointerEvent<HTMLButtonElement>) {
    const bounds = area.current?.getBoundingClientRect();
    if (event.button !== 0 || !onRotate || !bounds || rotationDrag.current) return;
    const x = bounds.left + (rect.x + rect.width / 2) * bounds.width;
    const y = bounds.top + (rect.y + rect.height / 2) * bounds.height;
    const start = Math.atan2(event.clientY - y, event.clientX - x);
    event.currentTarget.setPointerCapture(event.pointerId);
    rotationDrag.current = { id: event.pointerId, x, y, start, apply: onRotate };
  }

  function rotate(event: PointerEvent<HTMLButtonElement>) {
    const active = rotationDrag.current;
    if (active?.id !== event.pointerId) return;
    const x = event.clientX - active.x, y = event.clientY - active.y;
    if (Math.hypot(x, y) < 8) return;
    const degrees = (Math.atan2(y, x) - active.start) * 180 / Math.PI;
    const step = event.shiftKey ? 15 : 1;
    active.apply(Math.round(degrees / step) * step);
  }

  function begin(event: PointerEvent<HTMLButtonElement>, handle: Handle) {
    if (event.button !== 0 || drag.current) return;
    const bounds = area.current?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, rect, handle, x: event.clientX, y: event.clientY, width: bounds.width, height: bounds.height };
  }

  function handlers(handle: Handle) {
    return {
      onPointerDown: (event: PointerEvent<HTMLButtonElement>) => begin(event, handle),
      onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
        const active = drag.current;
        if (active?.id !== event.pointerId) return;
        const dx = (event.clientX - active.x) / active.width;
        const dy = (event.clientY - active.y) / active.height;
        onChange(adjust(active.rect, active.handle, dx, dy));
      },
      onLostPointerCapture: (event: PointerEvent<HTMLButtonElement>) => {
        if (event.pointerId === drag.current?.id) drag.current = null;
      },
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
        const step = event.shiftKey ? 0.05 : 0.005;
        const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
        const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
        if (dx || dy) {
          event.preventDefault();
          onChange(adjust(rect, handle, dx, dy));
        }
      },
    };
  }

  const style: CSSProperties = {
    left: rect.x * 100 + "%", top: rect.y * 100 + "%", width: rect.width * 100 + "%", height: rect.height * 100 + "%",
    outline: selected ? "1px solid #0284c7" : undefined, boxShadow: shade ? "0 0 0 200vmax rgb(15 23 42 / 55%)" : undefined,
  };
  return (
    <div className="absolute select-none" style={style}>
      {children}
      {selected ? (
        <button type="button" aria-label={"Move " + label} className="absolute inset-0 touch-none cursor-move focus-visible:outline-2 focus-visible:outline-sky-700"
          {...handlers("move")} />
      ) : (
        <button type="button" aria-label={"Select " + label} className="absolute inset-0 cursor-pointer hover:outline hover:outline-sky-400 focus-visible:outline-2 focus-visible:outline-sky-700"
          onClick={onSelect} />
      )}
      {selected && onRotate && (
        <button type="button" aria-label="Drag to rotate page" title="Drag to rotate · Shift for 15° steps"
          className="absolute -top-3 left-[70%] z-20 grid size-7 -translate-x-1/2 -translate-y-1/2 touch-none cursor-grab place-items-center rounded-full border border-sky-600 bg-white text-sky-700 shadow-sm active:cursor-grabbing"
          onPointerDown={beginRotation} onPointerMove={rotate}
          onLostPointerCapture={(event) => {
            if (rotationDrag.current?.id === event.pointerId) rotationDrag.current = null;
          }}
          onKeyDown={(event) => {
            const direction = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
            if (!direction) return;
            event.preventDefault();
            onRotate(direction * (event.shiftKey ? 15 : 1));
          }}>
          <RotateCw size={15} aria-hidden />
        </button>
      )}
      {selected && handles.map(([handle, position, name]) => (
        <button key={handle} type="button" aria-label={"Resize " + label + " from " + name} {...handlers(handle)}
          className={"absolute z-10 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 touch-none items-center justify-center focus-visible:outline-2 focus-visible:outline-sky-700 " + position}>
          <span className="pointer-events-none h-2.5 w-2.5 rounded-[2px] border border-sky-600 bg-white shadow-sm" />
        </button>
      ))}
    </div>
  );
}
