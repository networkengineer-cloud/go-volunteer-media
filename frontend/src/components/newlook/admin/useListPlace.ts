import { useLayoutEffect } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

// How far down a list someone was, by entry in the browser's history, so that
// Back from what they opened in it returns them there.
const places = new Map<string, number>();

export function useListPlace() {
  const { key } = useLocation();
  const navigationType = useNavigationType();

  useLayoutEffect(() => {
    const place = places.get(key);
    if (navigationType === 'POP' && place !== undefined) window.scrollTo(0, place);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- only when Back brings the list back
  // Runs on leaving, while the list is still on the page.
  useLayoutEffect(() => () => {
    places.set(key, window.scrollY);
  }, [key]);
}
