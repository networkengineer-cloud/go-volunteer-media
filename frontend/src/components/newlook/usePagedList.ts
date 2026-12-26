import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import axios from 'axios';

const PAGE_SIZE = 20;
const MAX_LIMIT = 100; // the API's

// How far down a list someone was, by entry in the browser's history, so that
// Back returns them there. Only numbers, no notes: people share devices, and
// the history outlives a log out.
const places = new Map<string, { start: number; count: number; scrollY: number }>();

interface Page<T> {
  items: T[];
  total: number;
  hasMore: boolean;
}

interface Request {
  limit: number;
  offset: number;
  signal: AbortSignal;
}

interface PagedListOptions<T, P extends Page<T>> {
  // What is listed, like the group and its filter. Another one starts over.
  source: string;
  fetchPage: (request: Request) => Promise<P>;
  keyOf: (item: T) => string | number;
  // Opens the list at one item rather than at its top.
  find?: {
    // How many come before it, or undefined if it isn't in the list.
    offset: (signal: AbortSignal) => Promise<number | undefined>;
    show: () => void;
  };
}

const errorText = (error: unknown) =>
  (axios.isAxiosError(error) && error.response?.data?.error) || 'Please try again.';

// Which part of the list to load to have this item in it: from the top, unless
// that is more than the API gives at once.
const rangeWith = (offset: number) => {
  const page = Math.floor(offset / PAGE_SIZE) * PAGE_SIZE;
  return page + PAGE_SIZE <= MAX_LIMIT ? { start: 0, count: page + PAGE_SIZE } : { start: page, count: PAGE_SIZE };
};

// A list from the API, a page at a time.
export function usePagedList<T, P extends Page<T>>(options: PagedListOptions<T, P>) {
  const { source, keyOf } = options;
  const { key } = useLocation();
  const navigationType = useNavigationType();

  const [loaded, setLoaded] = useState<{ source: string; start: number; page: P } | null>(null);
  const [failure, setFailure] = useState<{ source: string; message: string } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [version, setVersion] = useState(0);
  const requests = useRef(new AbortController());
  const scroll = useRef<(() => void) | null>(null);
  const reloading = useRef(false);

  // What was loaded for another source is not shown.
  const current = loaded?.source === source ? loaded : null;
  const start = current?.start ?? 0;
  const count = current?.page.items.length ?? 0;

  const now = {
    options, start, count, isLoaded: current !== null, place: navigationType === 'POP' ? places.get(key) : undefined,
  };
  const latest = useRef(now);
  useLayoutEffect(() => {
    latest.current = now;
  });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    requests.current = controller;
    const { options: { fetchPage, find }, place, isLoaded, ...shown } = latest.current;
    // A reload keeps as much as there is, and where someone is by now. If nothing
    // loaded yet, it is another try.
    const isReload = reloading.current && isLoaded;
    reloading.current = false;

    const load = async () => {
      let range = isReload ? shown : (place ?? { start: 0, count: 0 });
      let show = place && (() => window.scrollTo(0, place.scrollY));
      if (!isReload && !place && find) {
        const offset = await find.offset(signal);
        if (offset !== undefined) {
          range = rangeWith(offset);
          show = find.show;
        }
      }
      const limit = Math.min(Math.max(range.count, PAGE_SIZE), MAX_LIMIT);
      const page = await fetchPage({ limit, offset: range.start, signal });
      if (signal.aborted) return;
      scroll.current = (!isReload && show) || null;
      setLoaded({ source, start: range.start, page });
      setFailure(null);
    };
    load().catch((error) => {
      if (signal.aborted) return;
      console.error('Failed to load a list:', error);
      setFailure({ source, message: errorText(error) });
    });
    return () => controller.abort();
  }, [source, version]);

  // Once the items are on the page, and before they are painted.
  useLayoutEffect(() => {
    if (!loaded) return;
    scroll.current?.();
    scroll.current = null;
  }, [loaded]);

  // Runs on leaving this entry, while the page is still as it was.
  useLayoutEffect(
    () => () => {
      const { start, count } = latest.current;
      if (count > 0) places.set(key, { start, count, scrollY: window.scrollY });
    },
    [key],
  );

  const loadMore = async () => {
    if (!current || loadingMore) return;
    const { signal } = requests.current;
    setLoadingMore(true);
    try {
      const more = await options.fetchPage({ limit: PAGE_SIZE, offset: start + count, signal });
      if (signal.aborted) return;
      setLoaded((shown) => {
        // A reload may have come first. This page no longer follows on then.
        if (shown?.source !== source || shown.start !== start || shown.page.items.length !== count) return shown;
        // Something posted since moves the rest down, so a page can overlap the last.
        const known = new Set(shown.page.items.map(keyOf));
        const items = [...shown.page.items, ...more.items.filter((item) => !known.has(keyOf(item)))];
        return { ...shown, page: { ...shown.page, items, total: more.total, hasMore: more.hasMore } };
      });
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      setLoadingMore(false);
    }
  };

  // Loads the same items again, with what is new. They stay on the page meanwhile.
  const reload = useCallback(() => {
    reloading.current = true;
    setVersion((v) => v + 1);
  }, []);

  const change = (update: (page: P) => Partial<Page<T>>) =>
    setLoaded((shown) => shown && { ...shown, page: { ...shown.page, ...update(shown.page) } });

  const replace = (item: T) =>
    change(({ items }) => ({ items: items.map((i) => (keyOf(i) === keyOf(item) ? item : i)) }));

  const remove = (item: T) =>
    change(({ items, total }) => ({
      items: items.filter((i) => keyOf(i) !== keyOf(item)),
      total: Math.max(0, total - 1),
    }));

  return {
    page: current?.page ?? null,
    // How many come before the first one here.
    start,
    // The last page that loaded, also one for another source.
    lastPage: loaded?.page ?? null,
    error: failure?.source === source ? failure.message : null,
    loadingMore,
    loadMore,
    reload,
    replace,
    remove,
  };
}
