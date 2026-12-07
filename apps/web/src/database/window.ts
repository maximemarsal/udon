import { useCallback, useLayoutEffect, useState, type RefObject } from "react";

/** The span only moves by steps this large, so scrolling renders now and then rather than on every frame. */
const STEP = 340;

export interface Span {
  top: number;
  bottom: number;
}

/** Measures again whenever something scrolls or the window changes size, once per frame at most, and after every render. */
function useMeasure(measure: () => void): void {
  // After every render: what sits above or beside the element may have grown or shrunk along with it.
  useLayoutEffect(measure);

  useLayoutEffect(() => {
    let frame = 0;
    const schedule = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    // Scroll events do not bubble: capturing at the document hears every scrolling ancestor.
    document.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("scroll", schedule, { capture: true });
      window.removeEventListener("resize", schedule);
    };
  }, [measure]);
}

/**
 * The part of a tall element that is on screen, in its own coordinates, with a margin around it.
 * The window is the reference, whatever scrolls: what it does not show cannot be seen anyway, so
 * the same code serves a database that fills the page and one inside a page or a side panel.
 */
export function useVisibleSpan(ref: RefObject<HTMLElement | null>, margin: number): Span {
  const [span, setSpan] = useState<Span>({ top: 0, bottom: window.innerHeight + margin });
  const measure = useCallback(() => {
    const element = ref.current;
    if (!element) return;
    const { top: offset } = element.getBoundingClientRect();
    const top = Math.max(0, Math.floor((-offset - margin) / STEP) * STEP);
    const bottom = Math.ceil((window.innerHeight - offset + margin) / STEP) * STEP;
    setSpan((current) => (current.top === top && current.bottom === bottom ? current : { top, bottom }));
  }, [ref, margin]);
  useMeasure(measure);
  return span;
}

export interface Width {
  left: number;
  right: number;
}

/**
 * The same across: the part of a wide element shown through `clip`, the box that scrolls it
 * sideways, in the element's own coordinates and with a margin on each side.
 */
export function useVisibleWidth(ref: RefObject<HTMLElement | null>, clip: RefObject<HTMLElement | null>, margin: number): Width {
  const [width, setWidth] = useState<Width>({ left: 0, right: window.innerWidth + margin });
  const measure = useCallback(() => {
    const element = ref.current;
    if (!element) return;
    const box = clip.current?.getBoundingClientRect();
    const { left: offset } = element.getBoundingClientRect();
    const left = Math.max(0, Math.floor((Math.max(box?.left ?? 0, 0) - offset - margin) / STEP) * STEP);
    const right = Math.ceil((Math.min(box?.right ?? window.innerWidth, window.innerWidth) - offset + margin) / STEP) * STEP;
    setWidth((current) => (current.left === left && current.right === right ? current : { left, right }));
  }, [ref, clip, margin]);
  useMeasure(measure);
  return width;
}
