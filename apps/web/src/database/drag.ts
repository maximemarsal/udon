import { MouseSensor, PointerSensor, TouchSensor, useSensor, useSensors } from "@dnd-kit/core";

/** Dragging by a handle: the handle does nothing else, so the drag starts as soon as the pointer moves. */
export function useHandleSensors(distance = 5) {
  return useSensors(useSensor(PointerSensor, { activationConstraint: { distance } }));
}

/**
 * Dragging a whole card. With a mouse the drag starts after a few pixels; with a finger, after a
 * long press, so that swiping over the cards still scrolls the page.
 */
export function useCardSensors() {
  return useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 5 } }), useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }));
}
