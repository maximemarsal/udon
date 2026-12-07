import { useEffect, useState, type PointerEvent as ReactPointerEvent } from "react";

interface Drag {
  /** Size when the drag starts, in pixels. */
  from: number;
  min: number;
  max: number;
  /** How many pixels the size changes for one pixel of pointer travel (negative for a left or top handle). */
  factor: number;
  axis: "x" | "y";
  commit(size: number): void;
}

/**
 * Resizes a block by dragging a handle. The size follows the pointer locally and is saved once,
 * when the handle is released: other people see the result, not every pixel of the gesture.
 */
export function useResize(saved: number | null) {
  const [size, setSize] = useState<number | null>(null);
  // The size being dragged stays on screen until the saved one takes over, so nothing jumps in between.
  useEffect(() => setSize(null), [saved]);

  const start = (event: ReactPointerEvent, drag: Drag) => {
    event.preventDefault();
    event.stopPropagation();
    const origin = drag.axis === "x" ? event.clientX : event.clientY;
    let current = drag.from;
    const move = (moved: PointerEvent) => {
      const travel = (drag.axis === "x" ? moved.clientX : moved.clientY) - origin;
      current = Math.round(Math.min(drag.max, Math.max(drag.min, drag.from + travel * drag.factor)));
      setSize(current);
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      document.body.style.removeProperty("user-select");
      if (current !== saved) drag.commit(current);
      else setSize(null);
    };
    // Text must not get selected while the pointer travels over it.
    document.body.style.setProperty("user-select", "none");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };

  return { size, start };
}
