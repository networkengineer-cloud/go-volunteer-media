import { groupsApi } from '../../../api/client';
import type { ActivityItem } from '../../../api/client';
import { feedFilterParams, feedQuery } from '../../../utils/feedFilters';
import type { FeedFilters } from '../../../utils/feedFilters';
import { usePagedList } from '../usePagedList';

// The home feed of a group, a page at a time.
export function useGroupFeed(groupId: number, filters: FeedFilters) {
  const { page, lastPage, ...list } = usePagedList({
    source: `${groupId}?${new URLSearchParams(feedFilterParams(filters))}`,
    fetchPage: async (request) => (await groupsApi.getActivityFeed(groupId, { ...feedQuery(filters), ...request })).data,
    keyOf: (item: ActivityItem) => `${item.type}-${item.id}`,
  });
  return {
    ...list,
    feed: page,
    // Not known until the first page is in, and the same for every filter.
    includesCoverRequests: Boolean(lastPage?.includes_coverage_requests),
  };
}
