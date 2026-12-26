import { useCallback, useEffect, useRef, useState } from 'react';
import { groupsApi, scheduleApi } from '../../../api/client';
import type { ActivityItem, CoverageRequestListItem } from '../../../api/client';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { toBlocks } from '../../../pages/group/shiftBlocks';
import { formatDisplayName } from '../../../utils/formatName';
import { todayInZone } from '../../../utils/shelterTime';

// The server gives up on an answer by then, so nothing more will come.
const LOAD_TIMEOUT_MS = 120_000;

export interface MyHour {
  date: string;
  hour: number;
  coveringFor?: string;
  wantsCover: boolean;
}

// Each part is null until it is known, and stays so if it can't be loaded: the
// page then leaves it out rather than say there is nothing.
export interface Today {
  shifts: MyHour[][] | null;
  needsCover: CoverageRequestListItem[][] | null;
  news: ActivityItem | null;
}

const NOTHING_YET: Today = { shifts: null, needsCover: null, news: null };

// What Home shows beside the feed: your shifts today, open cover requests (both
// in blocks of back-to-back hours) and the newest announcement.
export function useToday(groupId: number, userId: number | undefined, hasSchedule: boolean) {
  const timeZone = useShelterTimeZone();
  const [loaded, setLoaded] = useState<Today & { groupId: number }>({ ...NOTHING_YET, groupId });
  const controllerRef = useRef<AbortController | null>(null);
  // The last load: the day it was for, and from when it may be tried again
  // because it failed or hangs (never, once all of it is there).
  const lastLoadRef = useRef({ day: '', retryFrom: 0 });

  const refresh = useCallback(() => {
    controllerRef.current?.abort();
    const { signal } = (controllerRef.current = new AbortController());
    const today = todayInZone(timeZone);
    const load = { day: today, retryFrom: Date.now() + LOAD_TIMEOUT_MS };
    lastLoadRef.current = load;
    const show = (part: Partial<Today>) =>
      setLoaded((shown) => ({ ...(shown.groupId === groupId ? shown : NOTHING_YET), ...part, groupId }));

    const parts = [
      groupsApi
        .getActivityFeed(groupId, { type: 'announcements', limit: 1, signal })
        .then(({ data }) => show({ news: data.items[0] ?? null })),
    ];
    if (hasSchedule) {
      parts.push(
        scheduleApi.getOverview(groupId, { signal }).then(({ data }) => {
          const mine = data.slots
            .filter((slot) => slot.date === today)
            .flatMap(({ date, hour, members }) =>
              members
                .filter((member) => member.user_id === userId)
                .map(({ status, covering_for }): MyHour => ({
                  date,
                  hour,
                  coveringFor: covering_for && formatDisplayName(covering_for),
                  wantsCover: status === 'needs_coverage',
                })),
            );
          show({ shifts: toBlocks(mine) });
        }),
        scheduleApi
          .listCoverageRequests(groupId, { signal })
          .then(({ data }) => {
            // A deleted account's requests stay open, without a name.
            const requests = data.filter((request) => request.requested_by_name);
            show({ needsCover: toBlocks(requests, (request) => request.requested_by_user_id) });
          }),
      );
    }
    // Only once all have ended, because trying again starts them all over.
    Promise.allSettled(parts).then((results) => {
      if (signal.aborted) return;
      const errors = results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []));
      if (errors.length > 0) console.error("Failed to load part of today's overview:", errors);
      load.retryFrom = errors.length > 0 ? 0 : Infinity;
    });
  }, [groupId, userId, hasSchedule, timeZone]);

  useEffect(() => {
    refresh();
    return () => controllerRef.current?.abort();
  }, [refresh]);

  // Phones keep a page for days, and yesterday's shift would still be "today".
  // Tries again after a failure too: a phone can wake up before its network.
  useEffect(() => {
    const check = () => {
      if (document.hidden) return;
      const isNewDay = lastLoadRef.current.day !== todayInZone(timeZone);
      if (!isNewDay && Date.now() < lastLoadRef.current.retryFrom) return;
      if (isNewDay) setLoaded((shown) => ({ ...shown, shifts: null, needsCover: null }));
      refresh();
    };
    const timer = setInterval(check, 60_000);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [refresh, timeZone]);

  const today: Today = loaded.groupId === groupId ? loaded : NOTHING_YET;
  return { today, refresh };
}
