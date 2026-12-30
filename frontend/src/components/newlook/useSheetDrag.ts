import { useRef } from 'react';
import type React from 'react';

// Less than this is a tap.
const SLOP = 6;
// In px per ms: a flick closes however short it is.
const FLICK = 0.5;
// A finger that rested this long before letting go didn't flick.
const REST_MS = 80;

interface Drag {
  pointerId: number;
  startX: number;
  startY: number;
  lastY: number;
  lastTime: number;
  // Downward, in px per ms.
  speed: number;
  moving: boolean;
}

// Lets a sheet be dragged down to close it. Spread `grip` on what it's dragged by,
// and give what's around the sheet `onClickCapture`, or the click that ends a drag
// with a mouse counts as a tap. The sheet follows through its style and data-dragging,
// so its content doesn't render again for every move.
export function useSheetDrag(sheetRef: React.RefObject<HTMLElement | null>, onClose: () => void, enabled: boolean) {
  const drag = useRef<Drag | null>(null);
  const wasDragged = useRef(false);

  // Without the offset the sheet's transition takes it back up.
  const letGo = () => {
    drag.current = null;
    const sheet = sheetRef.current;
    if (!sheet) return;
    delete sheet.dataset.dragging;
    sheet.style.transform = '';
  };

  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (!e.isPrimary) return;
    wasDragged.current = false;
    if (!enabled || e.button !== 0) return;
    drag.current = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, lastY: e.clientY, lastTime: e.timeStamp, speed: 0, moving: false };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const now = drag.current;
    const sheet = sheetRef.current;
    if (!now || !sheet || e.pointerId !== now.pointerId) return;
    // The mouse was let go somewhere else.
    if (e.buttons === 0) return letGo();

    const down = e.clientY - now.startY;
    if (!now.moving) {
      // Up counts too, or a mouse that is let go above the sheet clicks beside it.
      if (Math.abs(down) < SLOP || Math.abs(down) < Math.abs(e.clientX - now.startX)) return;
      now.moving = true;
      wasDragged.current = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      sheet.dataset.dragging = '';
    }
    if (e.timeStamp > now.lastTime) now.speed = (e.clientY - now.lastY) / (e.timeStamp - now.lastTime);
    now.lastY = e.clientY;
    now.lastTime = e.timeStamp;
    // Not up: all of the sheet is in view already.
    sheet.style.transform = `translateY(${Math.max(0, down)}px)`;
  };

  const onPointerUp = (e: React.PointerEvent<HTMLElement>) => {
    const now = drag.current;
    const sheet = sheetRef.current;
    if (!now || !sheet || e.pointerId !== now.pointerId) return;
    const speed = e.timeStamp - now.lastTime > REST_MS ? 0 : now.speed;
    const isFar = now.lastY - now.startY > Math.min(120, sheet.offsetHeight / 3);
    const closes = now.moving && (speed > FLICK || (isFar && speed > -FLICK));
    // Also before closing: a sheet that asks first or is still saving stays open.
    letGo();
    if (closes) onClose();
  };

  const onPointerCancel = (e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerId === drag.current?.pointerId) letGo();
  };

  const onClickCapture = (e: React.MouseEvent) => {
    // detail is 0 for the keyboard.
    if (wasDragged.current && e.detail !== 0) e.stopPropagation();
    wasDragged.current = false;
  };

  return { grip: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel }, onClickCapture };
}
