import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { groupsApi, scheduleApi } from '../../../api/client';
import type { ActivityItem, CoverageRequestListItem } from '../../../api/client';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { toBlocks } from '../../../pages/group/shiftBlocks';
import { formatDisplayName } from '../../../utils/formatName';
import { todayInZone } from '../../../utils/shelterTime';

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

  const refresh = useCallback(() => {
    controllerRef.current?.abort();
    const { signal } = (controllerRef.current = new AbortController());
    const show = (part: Partial<Today>) =>
      setLoaded((shown) => ({ ...(shown.groupId === groupId ? shown : NOTHING_YET), ...part, groupId }));
    const failed = (error: unknown) => {
      if (!axios.isCancel(error)) console.error("Failed to load part of today's overview:", error);
    };

    groupsApi
      .getActivityFeed(groupId, { type: 'announcements', limit: 1, signal })
      .then(({ data }) => show({ news: data.items[0] ?? null }))
      .catch(failed);

    if (!hasSchedule) return;
    const today = todayInZone(timeZone);
    scheduleApi
      .getOverview(groupId, { signal })
      .then(({ data }) => {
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
      })
      .catch(failed);
    scheduleApi
      .listCoverageRequests(groupId, { signal })
      .then(({ data }) => show({ needsCover: toBlocks(data, (request) => request.requested_by_user_id) }))
      .catch(failed);
  }, [groupId, userId, hasSchedule, timeZone]);

  useEffect(() => {
    refresh();
    return () => controllerRef.current?.abort();
  }, [refresh]);

  const today: Today = loaded.groupId === groupId ? loaded : NOTHING_YET;
  return { today, refresh };
}
