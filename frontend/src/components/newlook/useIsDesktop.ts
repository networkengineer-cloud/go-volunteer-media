import { useSyncExternalStore } from 'react';

const desktop = '(min-width: 900px)';

const subscribe = (onChange: () => void) => {
  const query = window.matchMedia(desktop);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
};

// For what CSS can't do: a different order or different controls. The width is
// the one the new look's stylesheets use.
export const useIsDesktop = () => useSyncExternalStore(subscribe, () => window.matchMedia(desktop).matches);
