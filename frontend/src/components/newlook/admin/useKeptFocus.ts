import { useEffect, useRef } from 'react';

// Goes on an element that stays, with tabIndex={-1}. When what had the focus
// left the page with newer data, like a deleted row, the element gets it.
// Otherwise a keyboard would start again from the top.
export function useKeptFocus<E extends HTMLElement>(data: unknown) {
  const ref = useRef<E>(null);
  const hadData = useRef(false);
  useEffect(() => {
    if (hadData.current && document.activeElement === document.body) ref.current?.focus({ preventScroll: true });
    hadData.current = Boolean(data);
  }, [data]);
  return ref;
}
