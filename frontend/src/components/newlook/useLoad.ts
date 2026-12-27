import { useEffect, useState } from 'react';

interface Loaded<T> {
  fetch: unknown;
  version: number | string;
  data: T | null;
  failed: boolean;
  // The version that could not be loaded, when older data is still shown.
  missed?: number | string;
}

// Loads something, again for another fetch function (which the caller memoizes)
// and for another version. A new version keeps what is shown until the new
// answer is there, and also when that fails. isLatest tells whether it is that
// version's, and missed that it couldn't be loaded.
export function useLoad<T>(fetch: (signal: AbortSignal) => Promise<T>, version: number | string) {
  const [loaded, setLoaded] = useState<Loaded<T> | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setLoaded({ fetch, version, data, failed: false });
      },
      (error) => {
        if (controller.signal.aborted) return;
        console.error('Failed to load:', error);
        setLoaded((shown) =>
          shown?.fetch === fetch && shown.data !== null
            ? { ...shown, missed: version }
            : { fetch, version, data: null, failed: true },
        );
      },
    );
    return () => controller.abort();
  }, [fetch, version]);

  const current = loaded?.fetch === fetch ? loaded : null;
  return {
    data: current?.data ?? null,
    failed: current?.failed ?? false,
    isLatest: current !== null && !current.failed && current.version === version,
    missed: current?.missed === version,
  };
}
