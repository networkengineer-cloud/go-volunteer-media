import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import axios from 'axios';
import { groupsApi } from '../../../api/client';
import type { ActivityItem } from '../../../api/client';
import { feedFilterParams, feedQuery, parseFeedFilters } from '../../../utils/feedFilters';
import type { FeedFilters } from '../../../utils/feedFilters';

const PAGE_SIZE = 20;
const MAX_LIMIT = 100; // the API's

// How far down the feed someone was, by entry in the browser's history, so that
// Back returns them there. Only numbers, no notes: people share devices, and
// the history outlives a log out.
const places = new Map<string, { count: number; scrollY: number }>();

interface Feed {
  source: string; // the group and filters it is for
  items: ActivityItem[];
  total: number;
  hasMore: boolean;
  includesCoverRequests: boolean;
}

const itemKey = (item: ActivityItem) => `${item.type}-${item.id}`;

const errorText = (error: unknown) =>
  (axios.isAxiosError(error) && error.response?.data?.error) || 'Please try again.';

// The home feed of a group, a page at a time.
export function useGroupFeed(groupId: number, filters: FeedFilters) {
  const { key } = useLocation();
  const navigationType = useNavigationType();
  const query = new URLSearchParams(feedFilterParams(filters)).toString();
  const source = `${groupId}?${query}`;

  const [feed, setFeed] = useState<Feed | null>(null);
  const [failure, setFailure] = useState<{ source: string; message: string } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [version, setVersion] = useState(0);
  const requests = useRef(new AbortController());
  const scrollTo = useRef<number | null>(null);
  const reloading = useRef(false);

  // What was loaded for another group or filter is not shown.
  const current = feed?.source === source ? feed : null;
  const count = current?.items.length ?? 0;

  const place = navigationType === 'POP' ? places.get(key) : undefined;
  const placeRef = useRef(place);
  const countRef = useRef(count);
  useLayoutEffect(() => {
    placeRef.current = place;
    countRef.current = count;
  });

  useEffect(() => {
    const controller = new AbortController();
    requests.current = controller;
    // A reload keeps as much as there is, and where someone is by now.
    const isReload = reloading.current;
    reloading.current = false;
    const returningTo = isReload ? undefined : placeRef.current;
    const wanted = isReload ? countRef.current : (returningTo?.count ?? 0);
    const limit = Math.min(Math.max(wanted, PAGE_SIZE), MAX_LIMIT);

    groupsApi
      .getActivityFeed(groupId, {
        ...feedQuery(parseFeedFilters(new URLSearchParams(query))),
        limit,
        signal: controller.signal,
      })
      .then(({ data }) => {
        scrollTo.current = returningTo?.scrollY ?? null;
        setFeed({
          source,
          items: data.items,
          total: data.total,
          hasMore: data.hasMore,
          includesCoverRequests: Boolean(data.includes_coverage_requests),
        });
        setFailure(null);
      })
      .catch((error) => {
        if (axios.isCancel(error)) return;
        console.error('Failed to load the feed:', error);
        setFailure({ source, message: errorText(error) });
      });
    return () => controller.abort();
  }, [groupId, query, source, version]);

  // Once the notes are on the page, and before they are painted.
  useLayoutEffect(() => {
    if (feed && scrollTo.current !== null) {
      window.scrollTo(0, scrollTo.current);
      scrollTo.current = null;
    }
  }, [feed]);

  // Runs on leaving this entry, while the page is still as it was.
  useLayoutEffect(
    () => () => {
      if (countRef.current > 0) places.set(key, { count: countRef.current, scrollY: window.scrollY });
    },
    [key],
  );

  const loadMore = async () => {
    if (!current || loadingMore) return;
    setLoadingMore(true);
    try {
      const { data } = await groupsApi.getActivityFeed(groupId, {
        ...feedQuery(filters),
        limit: PAGE_SIZE,
        offset: count,
        signal: requests.current.signal,
      });
      setFeed((shown) => {
        // A reload may have come first. This page no longer follows on then.
        if (shown?.source !== source || shown.items.length !== count) return shown;
        // Something posted since moves the rest down, so a page can overlap the last.
        const known = new Set(shown.items.map(itemKey));
        const items = [...shown.items, ...data.items.filter((item) => !known.has(itemKey(item)))];
        return { ...shown, items, total: data.total, hasMore: data.hasMore };
      });
    } catch (error) {
      if (!axios.isCancel(error)) throw error;
    } finally {
      setLoadingMore(false);
    }
  };

  // Loads the same notes again, with what is new. They stay on the page meanwhile.
  const reload = useCallback(() => {
    reloading.current = true;
    setVersion((v) => v + 1);
  }, []);

  const replace = (item: ActivityItem) =>
    setFeed((shown) => shown && { ...shown, items: shown.items.map((i) => (itemKey(i) === itemKey(item) ? item : i)) });

  const remove = (item: ActivityItem) =>
    setFeed(
      (shown) =>
        shown && {
          ...shown,
          items: shown.items.filter((i) => itemKey(i) !== itemKey(item)),
          total: Math.max(0, shown.total - 1),
        },
    );

  return {
    feed: current,
    error: failure?.source === source ? failure.message : null,
    loadingMore,
    loadMore,
    reload,
    replace,
    remove,
    // Not known until the first page is in, and the same for every filter.
    includesCoverRequests: feed?.includesCoverRequests ?? false,
  };
}
