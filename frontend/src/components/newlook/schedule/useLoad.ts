import { useEffect, useState } from 'react';

interface Loaded<T> {
  fetch: unknown;
  data: T | null;
  failed: boolean;
}

// Loads something, again for another fetch function (which the caller memoizes)
// and for another version. A new version keeps what is shown until the new
// answer is there, and also when that fails.
export function useLoad<T>(fetch: (signal: AbortSignal) => Promise<T>, version: number) {
  const [loaded, setLoaded] = useState<Loaded<T> | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setLoaded({ fetch, data, failed: false });
      },
      (error) => {
        if (controller.signal.aborted) return;
        console.error('Failed to load the schedule:', error);
        setLoaded((shown) => (shown?.fetch === fetch && shown.data !== null ? shown : { fetch, data: null, failed: true }));
      },
    );
    return () => controller.abort();
  }, [fetch, version]);

  const current = loaded?.fetch === fetch ? loaded : null;
  return { data: current?.data ?? null, failed: current?.failed ?? false };
}
