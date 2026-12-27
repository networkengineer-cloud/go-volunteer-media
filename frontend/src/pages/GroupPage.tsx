import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useParams, Link, useNavigate, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { groupsApi, animalsApi, authApi, updatesApi, groupDocumentsApi } from '../api/client';
import ConfirmDialog from '../components/ConfirmDialog';
import type { Group, Animal, GroupMembership, ActivityItem, CoverageRequestShift, GroupMember, UserSkillTag, GroupDocument } from '../api/client';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { useDebounce } from '../hooks/useDebounce';
import { useNewLook } from '../hooks/useNewLook';
import { useSwitchGroup } from '../hooks/useSwitchGroup';
import { formatDateLabel, formatSlotRangeLabel, dayOfWeekFromIso } from './group/scheduleGrid';
import SessionCommentDisplay from '../components/SessionCommentDisplay';
import AnnouncementForm from '../components/AnnouncementForm';
import EmptyState from '../components/EmptyState';
import SkeletonLoader from '../components/SkeletonLoader';
import ErrorState from '../components/ErrorState';
import GroupSearch from '../components/GroupSearch';
import Modal from '../components/Modal';
import ScriptsList from '../components/ScriptsList';
import { calculateAge, formatAge, formatQuarantineEndDate, localDayStartISO, localDayEndISO } from '../utils/dateUtils';
import { formatAnimalStatus } from '../utils/animalUtils';
import QuarantineApprovalBadge from '../components/QuarantineApprovalBadge';
import { formatDisplayName } from '../utils/formatName';
import { previewRoleKey } from '../utils/previewRole';
import { resolveGroupView } from '../utils/groupView';
import type { GroupView } from '../utils/groupView';
import AnimalsPage from '../components/newlook/animals/AnimalsPage';
import FilesPage from '../components/newlook/files/FilesPage';
import { DOCUMENTS, SCRIPTS } from '../components/newlook/files/fileLists';
import MembersPage from '../components/newlook/members/MembersPage';
import HomePage from '../components/newlook/home/HomePage';
import SchedulePage from '../components/newlook/schedule/SchedulePage';
import MorePage from '../components/newlook/MorePage';
import ScheduleTab from './group/ScheduleTab';
import './GroupPage.css';

type FilterType = 'all' | 'comments' | 'announcements' | 'coverage_requests';

// Matches GroupSearch.tsx's debounce delay for the same kind of free-text
// filter input.
const NAME_SEARCH_DEBOUNCE_MS = 400;

// A batched coverage_request can carry up to 300 shifts (the backend caps
// the query there) - render only this many rows before collapsing the rest
// behind a "Show more" toggle, so one big batch doesn't dominate the feed.
const COVERAGE_SHIFT_COLLAPSE_THRESHOLD = 8;

// A shift's status can be "claimed" with no resolved claimed_by_user - e.g.
// the claiming user was soft-deleted, so the backend's default Preload
// excludes them and omits the field entirely. From a volunteer's point of
// view that shift still needs a person, so treat it as open everywhere
// (pill color, status text, and the summary counts) rather than letting the
// two disagree.
function isShiftCovered(shift: CoverageRequestShift): boolean {
  return shift.status === 'claimed' && !!shift.claimed_by_user;
}

function summarizeCoverageShifts(shifts: CoverageRequestShift[]): string {
  const claimedCount = shifts.filter(isShiftCovered).length;
  const openCount = shifts.length - claimedCount;
  if (openCount === 0) {
    return `All ${claimedCount} shifts are covered — thank you!`;
  }
  // Deliberately doesn't distinguish "nobody's claimed yet" from "some have"
  // here - thanking the people who already claimed a shift right next to
  // "still need a volunteer" reads as pointed at whoever hasn't, which
  // isn't the intent. Save the thanks for once everything's covered above.
  return `${openCount} shift${openCount === 1 ? '' : 's'} still need${openCount === 1 ? 's' : ''} a volunteer — can you help?`;
}

const CoverageShiftList: React.FC<{ shifts: CoverageRequestShift[] }> = ({ shifts }) => {
  const [expanded, setExpanded] = useState(false);
  const visibleShifts = expanded ? shifts : shifts.slice(0, COVERAGE_SHIFT_COLLAPSE_THRESHOLD);
  const hiddenCount = shifts.length - visibleShifts.length;

  return (
    <>
      {shifts.length > 1 && (
        <p className="activity-coverage-request-summary">{summarizeCoverageShifts(shifts)}</p>
      )}
      <ul className="activity-coverage-request-list">
        {visibleShifts.map((shift) => (
          <li key={shift.id} className="activity-coverage-request">
            <span className="activity-coverage-request-shift">
              {formatDateLabel(shift.date)} &middot; {formatSlotRangeLabel(dayOfWeekFromIso(shift.date), shift.hour)}
            </span>
            <span
              className={`activity-coverage-request-status activity-coverage-request-status--${
                isShiftCovered(shift) ? 'claimed' : 'open'
              }`}
            >
              {isShiftCovered(shift)
                ? `Claimed by ${formatDisplayName(shift.claimed_by_user!)}`
                : `Needs coverage${shift.priority === 'optional' ? ' (optional)' : ''}`}
            </span>
          </li>
        ))}
      </ul>
      {hiddenCount > 0 && (
        <button type="button" className="activity-coverage-request-toggle" onClick={() => setExpanded(true)}>
          Show {hiddenCount} more
        </button>
      )}
      {expanded && shifts.length > COVERAGE_SHIFT_COLLAPSE_THRESHOLD && (
        <button type="button" className="activity-coverage-request-toggle" onClick={() => setExpanded(false)}>
          Show less
        </button>
      )}
    </>
  );
};

const GroupPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth(); // Ensure user is authenticated; also need their id for schedule actions
  const navigate = useNavigate();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const newLook = useNewLook();
  const switchGroup = useSwitchGroup();

  const [group, setGroup] = useState<Group | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [animals, setAnimals] = useState<Animal[]>([]);
  const [membership, setMembership] = useState<GroupMembership | null>(null);
  // Lets a real site admin preview this group as a group admin or member
  // would see it, without logging into a separate account. Persisted per
  // group in sessionStorage (survives tab-switching within the group,
  // clears on tab close) rather than component state alone.
  const [previewRole, setPreviewRole] = useState<'group_admin' | 'member' | null>(
    () => {
      const stored = id ? sessionStorage.getItem(previewRoleKey(id)) : null;
      return stored === 'group_admin' || stored === 'member' ? stored : null;
    }
  );
  // The address holds the tab, so reload, Back and shared links keep it.
  const viewMode = resolveGroupView(searchParams.get('view'), {
    group,
    // Not known until the membership has loaded; the page shows nothing before that.
    isMember: !membership || membership.is_member || membership.is_site_admin,
    newLook,
  });
  const setViewMode = (view: GroupView) => {
    if (view !== viewMode) setSearchParams({ view });
  };
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>('');
  const [filterType, setFilterType] = useState<FilterType>('all');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [nameSearch, setNameSearch] = useState<string>('');
  const debouncedNameSearch = useDebounce(nameSearch, NAME_SEARCH_DEBOUNCE_MS);
  // Mirrors debouncedNameSearch for normal typing, but "Clear Filters"
  // (see handleClearAnimalFilters) also sets this directly - bypassing the
  // debounce - so a statusFilter reset can't combine with a stale,
  // not-yet-caught-up search term in the same loadAnimals call. Kept in
  // sync with debouncedNameSearch by the effect further down, near
  // loadAnimals.
  const [effectiveNameSearch, setEffectiveNameSearch] = useState(debouncedNameSearch);
  const [showAnnouncementForm, setShowAnnouncementForm] = useState(false);
  const [showProtocolForm, setShowProtocolForm] = useState(false);
  const [showLengthOfStay, setShowLengthOfStay] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState<{ show: boolean; updateId: number | null; title: string }>({
    show: false, updateId: null, title: '',
  });
  
  // Activity Feed state (integrated from ActivityFeedPage)
  const [activities, setActivities] = useState<ActivityItem[]>([]);
  const [activityTotal, setActivityTotal] = useState(0);
  const [activityHasMore, setActivityHasMore] = useState(false);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityLoadingMore, setActivityLoadingMore] = useState(false);
  const [activityError, setActivityError] = useState('');
  // Members state
  const [members, setMembers] = useState<GroupMember[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState('');

  // Documents state
  const [documents, setDocuments] = useState<GroupDocument[]>([]);
  const [documentsLoading, setDocumentsLoading] = useState(false);
  const [documentsError, setDocumentsError] = useState('');
  const [docUploadTitle, setDocUploadTitle] = useState('');
  const [docUploadDescription, setDocUploadDescription] = useState('');
  const [docUploadFile, setDocUploadFile] = useState<File | null>(null);
  const [docUploading, setDocUploading] = useState(false);
  const [downloadingDocId, setDownloadingDocId] = useState<number | null>(null);
  const [openingDocId, setOpeningDocId] = useState<number | null>(null);
  const [docDeleteConfirm, setDocDeleteConfirm] = useState<{ show: boolean; doc: GroupDocument | null }>({ show: false, doc: null });
  const [showUploadModal, setShowUploadModal] = useState(false);
  const docFileInputRef = useRef<HTMLInputElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const [showTabsChevron, setShowTabsChevron] = useState(false);

  const closeUploadModal = useCallback(() => {
    setShowUploadModal(false);
    setDocUploadTitle('');
    setDocUploadDescription('');
    setDocUploadFile(null);
    if (docFileInputRef.current) docFileInputRef.current.value = '';
  }, []);

  // Skill tag state
  const [skillTags, setSkillTags] = useState<UserSkillTag[]>([]);
  const [editingMemberTags, setEditingMemberTags] = useState<number | null>(null); // userId being edited
  const [pendingTagIds, setPendingTagIds] = useState<number[]>([]);
  const [savingTags, setSavingTags] = useState(false);
  const [newSkillTagName, setNewSkillTagName] = useState('');
  const [newSkillTagColor, setNewSkillTagColor] = useState('#6b7280');
  const [creatingSkillTag, setCreatingSkillTag] = useState(false);
  const [showSkillTagForm, setShowSkillTagForm] = useState(false);
  const [deleteTagConfirm, setDeleteTagConfirm] = useState<{ show: boolean; tag: UserSkillTag | null }>({
    show: false, tag: null,
  });

  const [filterAnimal, setFilterAnimal] = useState<string>('');
  const [animalSearchQuery, setAnimalSearchQuery] = useState<string>('');
  const [showAnimalDropdown, setShowAnimalDropdown] = useState(false);
  const [filterTags, setFilterTags] = useState<string[]>([]);
  const [filterRating, setFilterRating] = useState<string>('');
  const [filterDateFrom, setFilterDateFrom] = useState<string>('');
  const [filterDateTo, setFilterDateTo] = useState<string>('');

  // Load group data and membership info. An answer that comes after a switch to
  // another group is ignored: it would put the last group on this one's page.
  const latestGroupRef = useRef<number | null>(null);
  const loadGroupData = async (groupId: number) => {
    latestGroupRef.current = groupId;
    try {
      setError('');
      const [groupRes, membershipRes] = await Promise.all([
        groupsApi.getById(groupId),
        groupsApi.getMembership(groupId)
      ]);
      if (latestGroupRef.current !== groupId) return;
      setGroup(groupRes.data);
      setMembership(membershipRes.data);
    } catch (error) {
      if (latestGroupRef.current !== groupId) return;
      console.error('Failed to load group data:', error);
      const err = error as { response?: { data?: { error?: string } } };
      setError(err.response?.data?.error || 'Failed to load group information. Please try again.');
    } finally {
      if (latestGroupRef.current === groupId) setLoading(false);
    }
  };

  // Load all groups for the switcher
  const loadAllGroups = async () => {
    try {
      const groupsRes = await groupsApi.getAll();
      setGroups(groupsRes.data);
    } catch (error) {
      console.error('Failed to load groups:', error);
    }
  };

  // Load animals with filters. Depends on effectiveNameSearch (normally
  // just debouncedNameSearch, see the sync effect below), not the raw
  // nameSearch, so this (and anything that depends on it) doesn't get a new
  // identity - and doesn't refetch - on every keystroke in the name-search
  // box.
  //
  // Cancels any request already in flight before starting a new one -
  // matching GroupSearch.tsx's AbortController pattern - so a group switch
  // or rapid filter change can't let a slower, older response land after a
  // newer one and overwrite it with stale animals.
  const animalsAbortControllerRef = useRef<AbortController | null>(null);
  const loadAnimals = useCallback(async (groupId: number) => {
    animalsAbortControllerRef.current?.abort();
    const controller = new AbortController();
    animalsAbortControllerRef.current = controller;

    try {
      const animalsRes = await animalsApi.getAll(groupId, statusFilter, effectiveNameSearch, { signal: controller.signal });
      setAnimals(animalsRes.data);
    } catch (error) {
      if (axios.isCancel(error)) return;
      console.error('Failed to load animals:', error);
    }
  }, [statusFilter, effectiveNameSearch]);

  // Cancel any in-flight animals request on unmount so it can't set state
  // on an unmounted component.
  useEffect(() => {
    return () => {
      animalsAbortControllerRef.current?.abort();
    };
  }, []);

  // Keeps effectiveNameSearch in sync with the debounced search value for
  // normal typing. handleClearAnimalFilters additionally sets
  // effectiveNameSearch directly, bypassing this, for the one case where
  // waiting for the debounce to catch up would be wrong (see its comment).
  useEffect(() => {
    setEffectiveNameSearch(debouncedNameSearch);
  }, [debouncedNameSearch]);

  // Once-per-page-visit data: email preferences, group details/membership,
  // and the full groups list (for the switcher). Deliberately depends only
  // on `id` - not on loadAnimals - so retyping in the name-search box or
  // changing the status filter can't re-trigger these unrelated fetches.
  useEffect(() => {
    const loadPreferences = async () => {
      try {
        const prefsRes = await authApi.getEmailPreferences();
        setShowLengthOfStay(prefsRes.data.show_length_of_stay || false);
      } catch (error) {
        console.error('Failed to load preferences:', error);
      }
    };

    loadPreferences();

    if (id) {
      loadGroupData(Number(id));
    }
    // Load all groups for the switcher
    loadAllGroups();

    // Re-read the preview role for whichever group we've just switched to -
    // the useState initializer above only ran once, on first mount.
    const stored = id ? sessionStorage.getItem(previewRoleKey(id)) : null;
    setPreviewRole(stored === 'group_admin' || stored === 'member' ? stored : null);
  }, [id]);

  useEffect(() => {
    if (!id) return;
    if (previewRole) {
      sessionStorage.setItem(previewRoleKey(id), previewRole);
    } else {
      sessionStorage.removeItem(previewRoleKey(id));
    }
  }, [id, previewRole]);

  // The one place that triggers loadAnimals: on mount/group switch, and
  // whenever the status or (debounced) name filter actually changes.
  useEffect(() => {
    if (id && !newLook) {
      loadAnimals(Number(id));
    }
  }, [id, newLook, loadAnimals]);

  // Clears both animal filters together. Also sets effectiveNameSearch
  // directly (not just nameSearch), bypassing the debounce - otherwise
  // statusFilter would clear immediately while effectiveNameSearch kept
  // its stale pre-clear value for up to NAME_SEARCH_DEBOUNCE_MS, so
  // loadAnimals would fire once with the wrong combination (new status +
  // old search term) before self-correcting.
  const handleClearAnimalFilters = () => {
    setStatusFilter('');
    setNameSearch('');
    setEffectiveNameSearch('');
  };

  const handleGroupSwitch = (newGroupId: number) => {
    if (newGroupId !== Number(id)) switchGroup(newGroupId, viewMode);
  };

  const handleAnnouncementSuccess = () => {
    setShowAnnouncementForm(false);
    // Refresh activity feed
    if (id) {
      loadActivityFeed(Number(id), true);
    }
  };

  const handleDeleteAnnouncement = async (updateId: number) => {
    if (!id) return;
    try {
      await updatesApi.delete(Number(id), updateId);
      setActivities((prev) => prev.filter((a) => !(a.type === 'announcement' && a.id === updateId)));
      setActivityTotal((prev) => Math.max(0, prev - 1));
      toast.showSuccess('Announcement deleted');
    } catch {
      toast.showError('Failed to delete announcement');
    }
  };

  // Load activity feed with filters (integrated from ActivityFeedPage).
  //
  // Cancels any request already in flight before starting a new one -
  // matching GroupSearch.tsx's/loadAnimals' AbortController pattern - so a
  // rapid filter change (e.g. from/to picked in quick succession) can't let
  // a slower, older response land after a newer one and overwrite it with
  // stale activity items.
  const activityAbortControllerRef = useRef<AbortController | null>(null);
  const loadActivityFeed = async (groupId: number, reset = false) => {
    activityAbortControllerRef.current?.abort();
    const controller = new AbortController();
    activityAbortControllerRef.current = controller;

    if (reset) {
      setActivityLoading(true);
      setActivities([]);
    } else {
      setActivityLoadingMore(true);
    }

    try {
      const offset = reset ? 0 : activities.length;
      const response = await groupsApi.getActivityFeed(groupId, {
        limit: 20,
        offset,
        type: filterType,
        animal: filterAnimal ? Number(filterAnimal) : undefined,
        tags: filterTags.length > 0 ? filterTags.join(',') : undefined,
        rating: filterRating || undefined,
        // Sent as full local-day-boundary instants, not the bare YYYY-MM-DD
        // the date inputs hold - the backend compares against precise
        // created_at timestamps, and this browser is the only place that
        // actually knows the volunteer's current local timezone (see
        // localDayStartISO/localDayEndISO in dateUtils.ts).
        from: filterDateFrom ? localDayStartISO(filterDateFrom) : undefined,
        to: filterDateTo ? localDayEndISO(filterDateTo) : undefined,
        signal: controller.signal,
      });

      if (reset) {
        setActivities(response.data.items);
      } else {
        setActivities([...activities, ...response.data.items]);
      }

      setActivityTotal(response.data.total);
      setActivityHasMore(response.data.hasMore);
      setActivityError('');
    } catch (err) {
      if (axios.isCancel(err)) return;
      console.error('Failed to load activity feed:', err);
      const errorMessage = (err as { response?: { data?: { error?: string } } }).response?.data?.error || 'Failed to load activity feed. Please try again.';
      setActivityError(errorMessage);
      toast.showError(errorMessage);
    } finally {
      // A superseded (now-aborted) request's `finally` must not flip the
      // loading flags back off after a newer request already set them -
      // only the request that's still current should clear them.
      if (activityAbortControllerRef.current === controller) {
        setActivityLoading(false);
        setActivityLoadingMore(false);
      }
    }
  };

  // Cancel any in-flight activity-feed request on unmount so it can't set
  // state on an unmounted component.
  useEffect(() => {
    return () => {
      activityAbortControllerRef.current?.abort();
    };
  }, []);

  const handleLoadMoreActivity = () => {
    if (id) {
      loadActivityFeed(Number(id), false);
    }
  };

  const clearActivityFilters = () => {
    setFilterType('all');
    setFilterAnimal('');
    setAnimalSearchQuery('');
    setFilterTags([]);
    setFilterRating('');
    setFilterDateFrom('');
    setFilterDateTo('');
  };

  const toggleTag = (tagName: string) => {
    if (filterTags.includes(tagName)) {
      setFilterTags(filterTags.filter(t => t !== tagName));
    } else {
      setFilterTags([...filterTags, tagName]);
    }
  };

  const hasActiveActivityFilters = filterType !== 'all' || filterAnimal || filterTags.length > 0 || filterRating || filterDateFrom || filterDateTo;

  // Filter animals based on search query
  const filteredAnimals = animals.filter(animal =>
    animal.name.toLowerCase().includes(animalSearchQuery.toLowerCase())
  );

  // Handle animal selection from dropdown
  const selectAnimal = (animalId: number, animalName: string) => {
    setFilterAnimal(animalId.toString());
    setAnimalSearchQuery(animalName);
    setShowAnimalDropdown(false);
  };

  // Clear animal filter
  const clearAnimalFilter = () => {
    setFilterAnimal('');
    setAnimalSearchQuery('');
    setShowAnimalDropdown(false);
  };

  // Load members when switching to members tab
  const loadMembers = async (groupId: number) => {
    setMembersLoading(true);
    setMembersError('');
    try {
      const [membersRes, tagsRes] = await Promise.all([
        groupsApi.getMembers(groupId),
        groupsApi.getUserSkillTags(groupId),
      ]);
      setMembers(membersRes.data);
      setSkillTags(tagsRes.data);
    } catch (err: unknown) {
      console.error('Failed to load members:', err);
      const axiosError = err as { response?: { data?: { error?: string } } };
      setMembersError(axiosError.response?.data?.error || 'Failed to load members');
    } finally {
      setMembersLoading(false);
    }
  };

  // The new look's pages load their own.
  useEffect(() => {
    if (id && viewMode === 'members' && !newLook) {
      loadMembers(Number(id));
    }
    if (id && viewMode === 'documents' && !newLook) {
      loadDocuments(Number(id));
    }
  }, [id, viewMode, newLook]);

  const loadDocuments = useCallback(async (groupId: number) => {
    setDocumentsLoading(true);
    setDocumentsError('');
    try {
      const res = await groupDocumentsApi.getAll(groupId);
      setDocuments(res.data);
    } catch {
      setDocumentsError('Failed to load documents');
    } finally {
      setDocumentsLoading(false);
    }
  }, []);

  const handleCreateSkillTag = useCallback(async () => {
    if (!id || !newSkillTagName.trim() || creatingSkillTag) return;
    setCreatingSkillTag(true);
    try {
      await groupsApi.createUserSkillTag(Number(id), newSkillTagName.trim(), newSkillTagColor);
      const name = newSkillTagName.trim();
      setNewSkillTagName('');
      setNewSkillTagColor('#6b7280');
      await loadMembers(Number(id));
      toast.showSuccess(`Skill tag "${name}" created`);
    } catch {
      toast.showError('Failed to create skill tag');
    } finally {
      setCreatingSkillTag(false);
    }
  }, [id, newSkillTagName, newSkillTagColor, creatingSkillTag]);

  // Load activity feed when filters change or view mode switches to activity.
  // The new look's HomePage loads its own.
  useEffect(() => {
    if (id && viewMode === 'activity' && !newLook) {
      loadActivityFeed(Number(id), true);
    }
  }, [id, viewMode, newLook, filterType, filterAnimal, filterTags, filterRating, filterDateFrom, filterDateTo]);

  // Track whether the tab bar has hidden tabs to the right. `group` is null
  // while the page is still loading, so tabsRef isn't attached to a DOM node
  // yet on first mount; depending on [group, membership] re-runs the effect
  // once both land (loadGroupData sets them together) and the membership-
  // gated tabs (Members/Documents) are actually in the DOM. The
  // ResizeObserver only catches the container's own box resizing (e.g.
  // viewport/layout changes) — it does not fire when scrollWidth grows from
  // added children — so it's a supplement to, not a replacement for, the
  // dependency array.
  useEffect(() => {
    const el = tabsRef.current;
    if (!el) return;
    const update = () => {
      setShowTabsChevron(el.scrollWidth > el.clientWidth && el.scrollLeft < el.scrollWidth - el.clientWidth - 1);
    };
    update();
    el.addEventListener('scroll', update);
    window.addEventListener('resize', update);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(update);
      resizeObserver.observe(el);
    }

    return () => {
      el.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      resizeObserver?.disconnect();
    };
  }, [group, membership, newLook]);

  // Close animal dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (!target.closest('.animal-filter-autocomplete')) {
        setShowAnimalDropdown(false);
      }
    };

    if (showAnimalDropdown) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [showAnimalDropdown]);

  if (loading) {
    return (
      <div className="group-page">
        <SkeletonLoader variant="rectangular" height="300px" />
        <div className="group-header">
          <SkeletonLoader variant="text" width="150px" />
          <SkeletonLoader variant="text" width="60%" height="2rem" />
          <SkeletonLoader variant="text" width="80%" />
        </div>
        <div className="skeleton-grid">
          <SkeletonLoader variant="card" count={6} />
        </div>
      </div>
    );
  }

  // Only a real site admin ever sees the "viewing as" control (gated on the
  // raw `membership`, never `displayMembership`, so the control itself can't
  // vanish once a preview role is active). Both preview roles imply real
  // group membership - that's what makes "member" preview show anything at
  // all, since most tabs are gated on is_member || is_site_admin.
  //
  // Gated on membership.is_site_admin (not just previewRole being set) as a
  // second line of defense against stale sessionStorage: previewRole is
  // persisted per-group, not per-user, so if a site admin leaves a preview
  // active and a different user logs into the same browser tab afterward,
  // previewRole would still be truthy for that new user. Requiring real
  // site-admin membership here means it can never downgrade (or upgrade) a
  // non-site-admin's own view.
  const displayMembership: GroupMembership | null = membership?.is_site_admin && previewRole
    ? {
        ...membership,
        is_member: true,
        is_site_admin: false,
        is_group_admin: previewRole === 'group_admin',
      }
    : membership;

  const canManage = Boolean(displayMembership?.is_group_admin || displayMembership?.is_site_admin);

  // Before the error below, so that Log out stays reachable when a group won't load.
  if (viewMode === 'more') {
    return <MorePage group={group} groups={groups} canManage={canManage} />;
  }

  if (error || !group) {
    return (
      <div className="group-page">
        <ErrorState
          title={error ? 'Unable to Load Group' : 'Group Not Found'}
          message={error || 'The group you\'re looking for doesn\'t exist or you don\'t have permission to view it.'}
          onRetry={error ? () => {
            setLoading(true);
            loadGroupData(Number(id));
          } : undefined}
          onGoBack={() => navigate('/dashboard')}
          goBackLabel="Back to Dashboard"
        />
      </div>
    );
  }

  // Preview-as-role control. Gated on the raw membership (never
  // displayMembership) so it stays visible while a preview is active -
  // otherwise switching to "Member" would immediately hide the control that
  // switched you there.
  const viewingAs = membership?.is_site_admin && (
    <div className="preview-as-role">
      <label htmlFor="preview-as-role-select" className="sr-only">Viewing as:</label>
      <select
        id="preview-as-role-select"
        value={previewRole ?? 'site_admin'}
        onChange={(e) => {
          const value = e.target.value;
          setPreviewRole(value === 'group_admin' || value === 'member' ? value : null);
        }}
        className="group-select preview-as-role-select"
        aria-label="Viewing as"
      >
        <option value="site_admin">Viewing as: Site Admin</option>
        <option value="group_admin">Viewing as: Group Admin</option>
        <option value="member">Viewing as: Member</option>
      </select>
    </div>
  );
  const viewingAsBanner = previewRole && membership?.is_site_admin && (
    <div className="preview-as-role-banner" role="status">
      <span>
        Previewing as {previewRole === 'group_admin' ? 'Group Admin' : 'Member'} - you're still really a
        site admin, this only changes what's shown.
      </span>
      <button
        type="button"
        className="preview-as-role-banner__exit"
        onClick={() => setPreviewRole(null)}
      >
        Exit preview
      </button>
    </div>
  );

  if (newLook) {
    // Until the group after a switch has loaded, `group` is still the last one.
    if (group.id !== Number(id)) return <SkeletonLoader variant="comment" count={5} />;
    const viewingAsControl = viewingAs && <div className="nl-viewing-as">{viewingAs}{viewingAsBanner}</div>;
    if (viewMode === 'schedule') {
      return (
        <SchedulePage
          key={group.id}
          groupId={group.id}
          userId={user?.id ?? 0}
          canManage={canManage}
          viewingAs={viewingAsControl}
        />
      );
    }
    if (viewMode === 'animals') {
      return <AnimalsPage key={group.id} groupId={group.id} canManage={canManage} viewingAs={viewingAsControl} />;
    }
    if (viewMode === 'protocols' || viewMode === 'documents') {
      return (
        <FilesPage
          key={`${viewMode} ${group.id}`}
          kind={viewMode === 'protocols' ? SCRIPTS : DOCUMENTS}
          groupId={group.id}
          canManage={canManage}
          viewingAs={viewingAsControl}
        />
      );
    }
    if (viewMode === 'members') {
      return (
        <MembersPage key={group.id} group={group} userId={user?.id ?? 0} canManage={canManage} viewingAs={viewingAsControl} />
      );
    }
    return (
      <HomePage
        key={group.id}
        group={group}
        canManage={canManage}
        isMember={Boolean(displayMembership?.is_member || displayMembership?.is_site_admin)}
        viewingAs={viewingAsControl}
      />
    );
  }

  return (
    <div className="group-page">
      {/* Hero Image */}
      {group.hero_image_url && (
        <div 
          className="group-hero-image" 
          style={{ backgroundImage: `url(${group.hero_image_url})` }}
          role="img"
          aria-label={`${group.name} hero image`}
        />
      )}

      {/* Group Header */}
      <div className="group-header">
        <div className="group-header-title">
          <h1>{group.name}</h1>
          {/* Group Switcher */}
          {groups.length > 1 && (
            <div className="group-switcher">
              <label htmlFor="group-select" className="sr-only">Switch group:</label>
              <select
                id="group-select"
                value={id}
                onChange={(e) => handleGroupSwitch(Number(e.target.value))}
                className="group-select"
                aria-label="Switch to a different group"
              >
                {groups.map(g => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {viewingAs}
        </div>
        <p className="group-description">{group.description}</p>
        {viewingAsBanner}
      </div>

      {/* View Mode Tabs */}
      <div className="group-tabs-outer">
        <div className="group-tabs" role="tablist" aria-label="Group view modes" ref={tabsRef}>
          <button
            role="tab"
            aria-selected={viewMode === 'activity'}
            aria-controls="activity-panel"
            id="activity-tab"
            className={`group-tab ${viewMode === 'activity' ? 'group-tab--active' : ''}`}
            onClick={() => setViewMode('activity')}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
            <span>Activity Feed</span>
          </button>
          <button
            role="tab"
            aria-selected={viewMode === 'animals'}
            aria-controls="animals-panel"
            id="animals-tab"
            className={`group-tab ${viewMode === 'animals' ? 'group-tab--active' : ''}`}
            onClick={() => setViewMode('animals')}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <circle cx="12" cy="8" r="4" />
              <path d="M6 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2" />
            </svg>
            <span>Animals ({animals.length})</span>
          </button>
          {group.has_protocols && (
            <button
              role="tab"
              aria-selected={viewMode === 'protocols'}
              aria-controls="protocols-panel"
              id="protocols-tab"
              className={`group-tab ${viewMode === 'protocols' ? 'group-tab--active' : ''}`}
              onClick={() => setViewMode('protocols')}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <path d="M14 2v6h6M16 13H8M16 17H8M10 9H8" />
              </svg>
              <span>Scripts</span>
            </button>
          )}
          {(displayMembership?.is_member || displayMembership?.is_site_admin) && (
            <button
              role="tab"
              aria-selected={viewMode === 'members'}
              aria-controls="members-panel"
              id="members-tab"
              className={`group-tab ${viewMode === 'members' ? 'group-tab--active' : ''}`}
              onClick={() => setViewMode('members')}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
              <span>Members</span>
            </button>
          )}
          {(displayMembership?.is_member || displayMembership?.is_site_admin) && (
            <button
              role="tab"
              aria-selected={viewMode === 'documents'}
              aria-controls="documents-panel"
              id="documents-tab"
              className={`group-tab ${viewMode === 'documents' ? 'group-tab--active' : ''}`}
              onClick={() => setViewMode('documents')}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
                <line x1="16" y1="13" x2="8" y2="13" />
                <line x1="16" y1="17" x2="8" y2="17" />
                <polyline points="10 9 9 9 8 9" />
              </svg>
              <span>Documents</span>
            </button>
          )}
          {group.scheduling_enabled && (displayMembership?.is_member || displayMembership?.is_site_admin) && (
            <button
              role="tab"
              aria-selected={viewMode === 'schedule'}
              aria-controls="schedule-panel"
              id="schedule-tab"
              className={`group-tab ${viewMode === 'schedule' ? 'group-tab--active' : ''}`}
              onClick={() => setViewMode('schedule')}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                <line x1="16" y1="2" x2="16" y2="6" />
                <line x1="8" y1="2" x2="8" y2="6" />
                <line x1="3" y1="10" x2="21" y2="10" />
              </svg>
              <span>Schedule</span>
            </button>
          )}
        </div>
        {showTabsChevron && (
          <button
            className="group-tabs-chevron"
            aria-hidden="true"
            tabIndex={-1}
            onClick={() => tabsRef.current?.scrollBy({ left: 160, behavior: 'smooth' })}
          >
            ›
          </button>
        )}
      </div>

      {/* Group Admin Quick Links */}
      {canManage && (
        <div className="group-admin-links" role="navigation" aria-label="Group administration links">
          <span className="group-admin-links__title">Quick Actions:</span>
          <Link to={`/groups/${id}/animals/new`} className="group-admin-link">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="16" />
              <line x1="8" y1="12" x2="16" y2="12" />
            </svg>
            <span>Add Animal</span>
          </Link>
          <button 
            type="button"
            className="group-admin-link"
            onClick={() => setShowAnnouncementForm(true)}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
              <path d="M13.73 21a2 2 0 0 1-3.46 0" />
            </svg>
            <span>Announcement</span>
          </button>
          <Link to="/admin/animal-tags" className="group-admin-link">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
              <line x1="7" y1="7" x2="7.01" y2="7" />
            </svg>
            <span>Manage Tags</span>
          </Link>
          {group.has_protocols && (
            <button 
              type="button"
              className="group-admin-link"
              onClick={() => {
                setViewMode('protocols');
                setShowProtocolForm(true);
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <path d="M14 2v6h6M16 13H8M16 17H8M10 9H8" />
              </svg>
              <span>Upload Script</span>
            </button>
          )}
        </div>
      )}

      {/* Activity Feed View */}
      {viewMode === 'activity' && (
        <div 
          id="activity-panel"
          role="tabpanel"
          aria-labelledby="activity-tab"
          className="group-content"
        >
          {id && <GroupSearch groupId={Number(id)} />}

          {/* Enhanced Activity Filter Bar */}
          <div className="activity-filter-bar">
            <div className="filter-row">
              <select
                id="activity-filter"
                value={filterType}
                onChange={(e) => setFilterType(e.target.value as FilterType)}
                className="filter-select"
                aria-label="Filter activity by type"
              >
                <option value="all">All Activity</option>
                <option value="comments">Comments Only</option>
                <option value="announcements">Announcements Only</option>
                <option value="coverage_requests">Coverage Requests Only</option>
              </select>

              {/* Searchable Animal Filter with Autocomplete */}
              <div className="animal-filter-autocomplete">
                <input
                  type="text"
                  value={animalSearchQuery}
                  onChange={(e) => {
                    setAnimalSearchQuery(e.target.value);
                    setShowAnimalDropdown(true);
                  }}
                  onFocus={() => setShowAnimalDropdown(true)}
                  placeholder="Search animals..."
                  className="filter-input"
                  aria-label="Search and filter by animal"
                />
                {animalSearchQuery && (
                  <button
                    type="button"
                    onClick={clearAnimalFilter}
                    className="animal-filter-clear"
                    aria-label="Clear animal filter"
                  >
                    ×
                  </button>
                )}
                {showAnimalDropdown && filteredAnimals.length > 0 && (
                  <div className="animal-dropdown">
                    {filteredAnimals.slice(0, 10).map(animal => (
                      <button
                        key={animal.id}
                        type="button"
                        onClick={() => selectAnimal(animal.id, animal.name)}
                        className="animal-dropdown-item"
                      >
                        🐕 {animal.name}
                      </button>
                    ))}
                    {filteredAnimals.length > 10 && (
                      <div className="animal-dropdown-more">
                        +{filteredAnimals.length - 10} more animals...
                      </div>
                    )}
                  </div>
                )}
              </div>

              <select
                value={filterRating}
                onChange={(e) => setFilterRating(e.target.value)}
                className="filter-select"
                aria-label="Filter by rating"
              >
                <option value="">All Ratings</option>
                <option value="5">😄 Great (5)</option>
                <option value="4">🙂 Good (4)</option>
                <option value="3">😐 Okay (3)</option>
                <option value="2">😕 Fair (2)</option>
                <option value="1">😟 Poor (1)</option>
                <option value="poor">😟 Poor Sessions (1-2)</option>
              </select>

              <div className="date-range-group" aria-label="Date range">
                <div className="date-range-inputs">
                  <input
                    type="date"
                    value={filterDateFrom}
                    onChange={(e) => setFilterDateFrom(e.target.value)}
                    className="filter-input"
                    placeholder="From"
                    aria-label="Filter from date"
                  />
                  <span className="date-range-separator" aria-hidden="true">–</span>
                  <input
                    type="date"
                    value={filterDateTo}
                    onChange={(e) => setFilterDateTo(e.target.value)}
                    className="filter-input"
                    placeholder="To"
                    aria-label="Filter to date"
                  />
                </div>
              </div>

              {hasActiveActivityFilters && (
                <button onClick={clearActivityFilters} className="btn-clear-filters">
                  Clear Filters
                </button>
              )}
            </div>

            {/* Quick Filters */}
            <div className="quick-filters">
              <span className="quick-filters-label">Quick Filters:</span>
              <button
                className={`quick-filter-btn ${filterTags.includes('behavior') ? 'active' : ''}`}
                onClick={() => toggleTag('behavior')}
                aria-pressed={filterTags.includes('behavior')}
              >
                ⚠️ Behavior
              </button>
              <button
                className={`quick-filter-btn ${filterTags.includes('medical') ? 'active' : ''}`}
                onClick={() => toggleTag('medical')}
                aria-pressed={filterTags.includes('medical')}
              >
                🏥 Medical
              </button>
              <button
                className={`quick-filter-btn ${filterRating === 'poor' ? 'active' : ''}`}
                onClick={() => setFilterRating(filterRating === 'poor' ? '' : 'poor')}
                aria-pressed={filterRating === 'poor'}
              >
                😟 Poor Sessions
              </button>
            </div>
          </div>

          {/* Activity Feed Content */}
          {activityLoading ? (
            <div className="activity-list">
              <SkeletonLoader variant="comment" count={5} />
            </div>
          ) : activityError ? (
            <ErrorState
              title="Unable to Load Activity Feed"
              message={activityError}
              onRetry={() => id && loadActivityFeed(Number(id), true)}
            />
          ) : activities.length === 0 ? (
            <div className="empty-state">
              <p>No activity found</p>
              {hasActiveActivityFilters && (
                <button onClick={clearActivityFilters} className="btn-primary">
                  Clear Filters
                </button>
              )}
            </div>
          ) : (
            <div className="activity-list">
              {activities.map((activity) => {
                const canDeleteAnnouncement =
                  activity.type === 'announcement' &&
                  (displayMembership?.is_group_admin || displayMembership?.is_site_admin);
                return (
                <div key={`${activity.type}-${activity.id}`} className="activity-card">
                  <div className="activity-header">
                    {activity.animal && (
                      <Link to={`/groups/${id}/animals/${activity.animal.id}/view`} className="activity-animal">
                        <span
                          className={`activity-animal-avatar ${activity.animal.image_url ? '' : 'avatar-missing'}`}
                          aria-hidden="true"
                        >
                          {activity.animal.image_url && (
                            <img
                              src={activity.animal.image_url}
                              alt=""
                              loading="lazy"
                              onError={(e) => {
                                e.currentTarget.style.display = 'none';
                                e.currentTarget.parentElement?.classList.add('avatar-missing');
                              }}
                            />
                          )}
                          <span className="avatar-fallback">
                            {(activity.animal.name?.trim()[0] || '?').toUpperCase()}
                          </span>
                        </span>
                        <span className="activity-animal-name">{activity.animal.name}</span>
                      </Link>
                    )}
                    <span className="activity-meta">
                      by {activity.user ? formatDisplayName(activity.user) : 'Unknown'} • {new Date(activity.created_at).toLocaleDateString()} at{' '}
                      {new Date(activity.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>

                  {activity.tags && activity.tags.length > 0 && (
                    <div className="activity-tags">
                      {activity.tags.map((tag) => (
                        <span key={tag.id} className="tag-badge" style={{ backgroundColor: tag.color }}>
                          🏷️ {tag.name}
                        </span>
                      ))}
                      {activity.metadata?.session_rating && (
                        <span className="session-rating-badge">
                          Session: {['', '😟', '😕', '😐', '🙂', '😄'][activity.metadata.session_rating]}
                        </span>
                      )}
                    </div>
                  )}

                  <div className="activity-content">
                    {activity.type === 'announcement' && activity.title && (
                      <h3 className="activity-title">{activity.title}</h3>
                    )}

                    {activity.type === 'comment' ? (
                      <SessionCommentDisplay comment={activity} />
                    ) : activity.type === 'coverage_request' ? (
                      activity.coverage_shifts && activity.coverage_shifts.length > 0 && (
                        <CoverageShiftList shifts={activity.coverage_shifts} />
                      )
                    ) : (
                      <p className="activity-text">{activity.content}</p>
                    )}

                    {activity.image_url && (
                      <img src={activity.image_url} alt="Activity" className="activity-image" />
                    )}
                  </div>

                  {(activity.animal || canDeleteAnnouncement || activity.type === 'coverage_request') && (
                    <div className="activity-footer">
                      {activity.animal && (
                        <Link to={`/groups/${id}/animals/${activity.animal.id}/view`} className="btn-view-profile">
                          View {activity.animal.name}'s Profile →
                        </Link>
                      )}
                      {activity.type === 'coverage_request' && (
                        <Link to={`/groups/${id}?view=schedule`} className="btn-view-profile">
                          View in schedule →
                        </Link>
                      )}
                      {canDeleteAnnouncement && (
                        <button
                          className="btn-delete-announcement"
                          onClick={() => setDeleteConfirm({ show: true, updateId: activity.id, title: activity.title || 'Untitled' })}
                          title="Delete announcement"
                          aria-label={`Delete announcement: ${activity.title || 'Untitled'}`}
                        >
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                            <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                          </svg>
                        </button>
                      )}
                    </div>
                  )}
                </div>
                );
              })}

              {activityHasMore && (
                <div className="load-more-container">
                  <button
                    onClick={handleLoadMoreActivity}
                    className="btn-load-more"
                    disabled={activityLoadingMore}
                  >
                    {activityLoadingMore ? 'Loading...' : 'Load More Activity'}
                  </button>
                  <span className="results-info">
                    Showing {activities.length} of {activityTotal}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Animals Grid View */}
      {viewMode === 'animals' && (
        <div 
          id="animals-panel"
          role="tabpanel"
          aria-labelledby="animals-tab"
          className="group-content"
        >
          <div className="animals-section">
            <div className="section-header">
              <h2>Animals</h2>
            </div>

            {id && <GroupSearch groupId={Number(id)} />}

            {/* Filters */}
            <div className="filters-section">
              <div className="filter-group">
                <label htmlFor="status-filter">Status:</label>
                <select
                  id="status-filter"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  aria-label="Filter animals by status"
                >
                  <option value="">Available, Bite Quarantine, Vet Care & Behavior Mod (default)</option>
                  <option value="all">All Animals</option>
                  <option value="available">Available Only</option>
                  <option value="foster">Foster</option>
                  <option value="bite_quarantine">Bite Quarantine Only</option>
                  <option value="under_vet_care">Under Vet Care Only</option>
                  <option value="under_behavior_mod">Under Behavior Mod Only</option>
                  <option value="archived">Archived</option>
                </select>
              </div>
              <div className="filter-group">
                <label htmlFor="name-search">Search by name:</label>
                <input
                  id="name-search"
                  type="text"
                  placeholder="Enter animal name..."
                  value={nameSearch}
                  onChange={(e) => setNameSearch(e.target.value)}
                  aria-label="Search animals by name"
                />
              </div>
            </div>

            {/* Animals Grid */}
            {animals.length === 0 ? (
              <EmptyState
                icon={
                  <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                }
                title={statusFilter || nameSearch ? 'No animals match your filters' : `No animals in ${group.name} yet`}
                description={
                  statusFilter || nameSearch
                    ? 'Try adjusting your search or filter to see more results.'
                    : (displayMembership?.is_group_admin || displayMembership?.is_site_admin)
                      ? `Get started by adding your first animal to ${group.name}. Animals added here will be visible to all group members.`
                      : `This group doesn't have any animals yet. An admin will need to add animals before volunteers can share updates.`
                }
                primaryAction={
                  (statusFilter || nameSearch)
                    ? {
                        label: 'Clear Filters',
                        onClick: handleClearAnimalFilters,
                      }
                    : (displayMembership?.is_group_admin || displayMembership?.is_site_admin)
                      ? {
                          label: 'Add First Animal',
                          onClick: () => navigate(`/groups/${id}/animals/new`),
                        }
                      : undefined
                }
              />
            ) : (
              <div className="animals-grid">
                {animals.map((animal) => {
                  // Calculate duplicate name info
                  const duplicates = animals.filter(a => 
                    a.name.toLowerCase() === animal.name.toLowerCase()
                  );
                  const hasDuplicates = duplicates.length > 1;
                  const duplicateIndex = hasDuplicates 
                    ? duplicates.sort((a, b) => a.id - b.id).findIndex(a => a.id === animal.id) + 1
                    : 0;
                  const { years: cardAgeYears, months: cardAgeMonths } = calculateAge(animal.estimated_birth_date, animal.age);
                  
                  return (
                    <div
                      key={animal.id}
                      className="animal-card"
                      role="link"
                      tabIndex={0}
                      aria-label={`View ${animal.name}`}
                      onClick={() => navigate(`/groups/${id}/animals/${animal.id}/view`)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          navigate(`/groups/${id}/animals/${animal.id}/view`);
                        }
                      }}
                    >
                      {animal.image_url && (
                        <img
                          src={animal.image_url}
                          alt={animal.name}
                          className="animal-card-image"
                        />
                      )}
                      <div className="animal-info">
                        <div className="animal-header-badges">
                          <h3>{animal.name}</h3>
                          {hasDuplicates && (
                            <span 
                              className="badge badge-duplicate" 
                              title={`${duplicates.length} animals named "${animal.name}"`}
                              aria-label={`${duplicateIndex} of ${duplicates.length} animals named ${animal.name}`}
                            >
                              {duplicateIndex} of {duplicates.length}
                            </span>
                          )}
                          {animal.is_returned && (
                            <span
                              className="badge badge-returned"
                              title="Previously adopted and returned to shelter"
                              aria-label="Returned"
                            >
                              Returned
                            </span>
                          )}
                        </div>
                        {animal.breed && <p className="breed">{animal.breed}</p>}
                        <p className="age">{formatAge(cardAgeYears, cardAgeMonths)}</p>
                        {animal.status === 'bite_quarantine' ? (
                          <div className="quarantine-block">
                            <span className="status bite_quarantine">{formatAnimalStatus(animal.status)}</span>
                            <div className="quarantine-meta">
                              {animal.quarantine_start_date && (
                                <span className="quarantine-end-text">
                                  Ends: {formatQuarantineEndDate(animal, 'short')}
                                </span>
                              )}
                              <QuarantineApprovalBadge status={animal.quarantine_approval_status} />
                            </div>
                          </div>
                        ) : (
                          <span className={`status ${animal.status}`}>{formatAnimalStatus(animal.status)}</span>
                        )}
                        {showLengthOfStay && animal.arrival_date && (
                          <p className="length-of-stay">
                            {(() => {
                              const arrivalDate = new Date(animal.arrival_date);
                              const now = new Date();
                              const diffTime = Math.abs(now.getTime() - arrivalDate.getTime());
                              const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
                              return `${diffDays} day${diffDays !== 1 ? 's' : ''} at shelter`;
                            })()}
                          </p>
                        )}
                        {animal.tags && animal.tags.length > 0 && (
                          <div className="animal-tags">
                            {animal.tags.map((tag) => (
                              <span
                                key={tag.id}
                                className="animal-tag"
                                style={{
                                  backgroundColor: `${tag.color}15`,
                                  color: tag.color,
                                  borderColor: tag.color
                                }}
                                title={tag.name}
                              >
                                {tag.name}
                              </span>
                            ))}
                          </div>
                        )}
                        {/* Both pills link to /photos — PhotoGallery renders images and videos on the same page */}
                        <div className="media-indicator">
                          {(animal.image_count ?? 0) > 0 ? (
                            <Link
                              to={`/groups/${id}/animals/${animal.id}/photos`}
                              className="media-pill has-media"
                              onClick={(e) => e.stopPropagation()}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') e.stopPropagation();
                              }}
                              aria-label={`${animal.image_count} photos`}
                            >
                              📷 {animal.image_count}
                            </Link>
                          ) : (
                            <span className="media-pill no-media" aria-label="0 photos">📷 0</span>
                          )}
                          {(animal.video_count ?? 0) > 0 ? (
                            <Link
                              to={`/groups/${id}/animals/${animal.id}/photos`}
                              className="media-pill has-media"
                              onClick={(e) => e.stopPropagation()}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') e.stopPropagation();
                              }}
                              aria-label={`${animal.video_count} videos`}
                            >
                              🎥 {animal.video_count}
                            </Link>
                          ) : (
                            <span className="media-pill no-media" aria-label="0 videos">🎥 0</span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Scripts View */}
      {viewMode === 'protocols' && group.has_protocols && (
        <div 
          id="protocols-panel"
          role="tabpanel"
          aria-labelledby="protocols-tab"
          className="group-content"
        >
          <ScriptsList 
            groupId={Number(id)} 
            isGroupAdmin={displayMembership?.is_group_admin || displayMembership?.is_site_admin}
            showFormExternal={showProtocolForm}
            onShowFormChange={setShowProtocolForm}
            hideAddButton
          />
        </div>
      )}

      {/* Members View */}
      {viewMode === 'members' && (displayMembership?.is_member || displayMembership?.is_site_admin) && (
        <div
          id="members-panel"
          role="tabpanel"
          aria-labelledby="members-tab"
          className="group-content"
        >
          <div className="members-section">
            <div className="section-header">
              <h2>Members</h2>
              {(displayMembership?.is_group_admin || displayMembership?.is_site_admin) && (
                <button
                  className="btn-secondary btn-manage-tags"
                  onClick={() => setShowSkillTagForm(v => !v)}
                >
                  {showSkillTagForm ? 'Hide Skill Tags' : 'Manage Skill Tags'}
                </button>
              )}
            </div>

            {/* Skill tag management panel (group admins only) */}
            {showSkillTagForm && (displayMembership?.is_group_admin || displayMembership?.is_site_admin) && (
              <div className="skill-tag-panel">
                <h3 className="skill-tag-panel__title">Group Skill Tags</h3>
                <div className="skill-tag-list">
                  {skillTags.map(tag => (
                    <span
                      key={tag.id}
                      className="skill-tag"
                      style={{ backgroundColor: tag.color }}
                    >
                      {tag.name}
                      <button
                        className="skill-tag__delete"
                        onClick={() => setDeleteTagConfirm({ show: true, tag })}
                        aria-label={`Delete ${tag.name} tag`}
                      >×</button>
                    </span>
                  ))}
                </div>
                <form
                  onSubmit={(e) => { e.preventDefault(); void handleCreateSkillTag(); }}
                  className="skill-tag-form"
                >
                  <input
                    type="text"
                    className="skill-tag-form__name"
                    value={newSkillTagName}
                    onChange={e => setNewSkillTagName(e.target.value)}
                    placeholder="Tag name (e.g. Beginner)"
                    maxLength={50}
                    required
                  />
                  <input
                    type="color"
                    className="skill-tag-form__color"
                    value={newSkillTagColor}
                    onChange={e => setNewSkillTagColor(e.target.value)}
                    title="Tag color"
                  />
                  <button type="submit" className="btn-primary btn-manage-tags" disabled={creatingSkillTag || !newSkillTagName.trim()}>Add Tag</button>
                </form>
              </div>
            )}

            {membersLoading ? (
              <SkeletonLoader variant="card" count={4} />
            ) : membersError ? (
              <ErrorState
                title="Unable to Load Members"
                message={membersError}
                onRetry={() => id && loadMembers(Number(id))}
              />
            ) : members.length === 0 ? (
              <EmptyState
                icon={
                  <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                    <circle cx="9" cy="7" r="4" />
                  </svg>
                }
                title="No members found"
                description="This group doesn't have any members yet."
              />
            ) : (
              <div className="members-list">
                {members.map((member) => {
                  const displayName = [member.first_name, member.last_name].filter(Boolean).join(' ');
                  const initial = (displayName || member.username).charAt(0).toUpperCase();
                  const isEditingThisMember = editingMemberTags === member.user_id;
                  return (
                    <div key={member.user_id} className="member-card">
                      <div className="member-avatar">{initial}</div>
                      <div className="member-info">
                        <div className="member-name">
                          {displayName || member.username}
                          {displayName && <span className="member-username">@{member.username}</span>}
                        </div>
                        <div className="member-roles">
                          {member.is_site_admin && <span className="member-badge member-badge--site-admin">Site Admin</span>}
                          {member.is_group_admin && <span className="member-badge member-badge--group-admin">Group Admin</span>}
                        </div>
                        {/* Skill tags */}
                        {member.skill_tags && member.skill_tags.length > 0 && (
                          <div className="member-skill-tags">
                            {member.skill_tags.map(tag => (
                              <span
                                key={tag.id}
                                className="skill-tag skill-tag--small"
                                style={{ backgroundColor: tag.color }}
                              >
                                {tag.name}
                              </span>
                            ))}
                          </div>
                        )}
                        {/* Inline skill-tag editor for group admins */}
                        {isEditingThisMember && (displayMembership?.is_group_admin || displayMembership?.is_site_admin) && (
                          <div className="skill-tag-editor">
                            <div className="skill-tag-editor__options">
                              {skillTags.map(tag => {
                                const selected = pendingTagIds.includes(tag.id);
                                return (
                                  <button
                                    key={tag.id}
                                    type="button"
                                    className={`skill-tag-option ${selected ? 'skill-tag-option--selected' : ''}`}
                                    onClick={() => setPendingTagIds(ids => selected ? ids.filter(i => i !== tag.id) : [...ids, tag.id])}
                                    style={{
                                      backgroundColor: selected ? tag.color : undefined,
                                      borderColor: tag.color,
                                    }}
                                  >
                                    {tag.name}
                                  </button>
                                );
                              })}
                            </div>
                            <div className="skill-tag-editor__actions">
                              <button
                                className="btn-primary btn-tag-action"
                                disabled={savingTags}
                                onClick={async () => {
                                  if (!id) return;
                                  setSavingTags(true);
                                  try {
                                    await groupsApi.assignUserSkillTags(Number(id), member.user_id, pendingTagIds);
                                    await loadMembers(Number(id));
                                    setEditingMemberTags(null);
                                  } catch {
                                    toast.showError('Failed to save skill tags');
                                  } finally {
                                    setSavingTags(false);
                                  }
                                }}
                              >
                                {savingTags ? 'Saving…' : 'Save'}
                              </button>
                            </div>
                          </div>
                        )}
                        {(member.email || member.phone_number) && (
                          <div className="member-contact">
                            {member.email && <span>{member.email}</span>}
                            {member.phone_number && <span>{member.phone_number}</span>}
                          </div>
                        )}
                      </div>
                      <div className="member-card__actions">
                        <Link to={`/users/${member.user_id}/profile`} className="btn-view-profile">
                          View Profile
                        </Link>
                        {(displayMembership?.is_group_admin || displayMembership?.is_site_admin) && (
                          skillTags.length > 0 ? (
                            <button
                              className="btn-secondary btn-edit-tags"
                              onClick={() => {
                                if (isEditingThisMember) {
                                  setEditingMemberTags(null);
                                } else {
                                  setEditingMemberTags(member.user_id);
                                  setPendingTagIds((member.skill_tags || []).map(t => t.id));
                                }
                              }}
                            >
                              {isEditingThisMember ? 'Cancel' : 'Edit Tags'}
                            </button>
                          ) : (
                            <span className="no-tags-hint">Use "Manage Skill Tags" to create tags</span>
                          )
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Documents View */}
      {viewMode === 'documents' && (displayMembership?.is_member || displayMembership?.is_site_admin) && (
        <div
          id="documents-panel"
          role="tabpanel"
          aria-labelledby="documents-tab"
          className="group-content"
        >
          <div className="documents-section">
            <div className="documents-section-header">
              <h2>Group Documents</h2>
              {(displayMembership?.is_group_admin || displayMembership?.is_site_admin) && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setShowUploadModal(true)}
                >
                  + Upload Document
                </button>
              )}
            </div>

            {/* Documents grid */}
            {documentsLoading && <SkeletonLoader />}
            {documentsError && <ErrorState message={documentsError} />}
            {!documentsLoading && !documentsError && documents.length === 0 && (
              <EmptyState title="No documents yet" description="No documents have been uploaded for this group." />
            )}
            {!documentsLoading && !documentsError && documents.length > 0 && (
              <div className="document-grid">
                {documents.map((doc) => {
                  const ext = doc.file_name.split('.').pop()?.toUpperCase() ?? 'FILE';
                  const fileSize = doc.file_size >= 1024 * 1024
                    ? `${(doc.file_size / (1024 * 1024)).toFixed(1)} MB`
                    : `${(doc.file_size / 1024).toFixed(1)} KB`;
                  const uploadDate = new Date(doc.created_at).toLocaleDateString();
                  return (
                    <div key={doc.id} className="document-card">
                      <div className="document-card__type-badge" aria-hidden="true">{ext}</div>
                      <div className="document-card__title">{doc.title}</div>
                      {doc.description && (
                        <div className="document-card__description">{doc.description}</div>
                      )}
                      <div className="document-card__meta">
                        <span>{fileSize}</span>
                        <span>{uploadDate}</span>
                      </div>
                      <div className="document-card__actions">
                        <button
                          type="button"
                          className="document-card__open-btn"
                          disabled={openingDocId === doc.id}
                          aria-label={`Open ${doc.title}`}
                          onClick={async () => {
                            setOpeningDocId(doc.id);
                            try {
                              const res = await groupDocumentsApi.serve(doc.file_url);
                              const url = URL.createObjectURL(res.data as Blob);
                              const a = document.createElement('a');
                              a.href = url;
                              a.target = '_blank';
                              a.rel = 'noopener noreferrer';
                              a.click();
                              setTimeout(() => URL.revokeObjectURL(url), 10000);
                            } catch {
                              toast.showError('Failed to open document');
                            } finally {
                              setOpeningDocId(null);
                            }
                          }}
                        >
                          {openingDocId === doc.id ? 'Opening…' : 'Open'}
                        </button>
                        <button
                          type="button"
                          className="document-card__icon-btn"
                          disabled={downloadingDocId === doc.id}
                          aria-label={`Download ${doc.title}`}
                          title="Download"
                          onClick={async () => {
                            setDownloadingDocId(doc.id);
                            try {
                              const res = await groupDocumentsApi.serve(doc.file_url);
                              const url = URL.createObjectURL(res.data as Blob);
                              const a = document.createElement('a');
                              a.href = url;
                              a.download = doc.file_name;
                              a.click();
                              URL.revokeObjectURL(url);
                            } catch {
                              toast.showError('Failed to download document');
                            } finally {
                              setDownloadingDocId(null);
                            }
                          }}
                        >
                          ↓
                        </button>
                        {(displayMembership?.is_group_admin || displayMembership?.is_site_admin) && (
                          <button
                            type="button"
                            className="document-card__icon-btn document-card__icon-btn--danger"
                            aria-label={`Delete ${doc.title}`}
                            title="Delete"
                            onClick={() => setDocDeleteConfirm({ show: true, doc })}
                          >
                            🗑
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {viewMode === 'schedule' && group.scheduling_enabled && (displayMembership?.is_member || displayMembership?.is_site_admin) && id && (
        <div
          id="schedule-panel"
          role="tabpanel"
          aria-labelledby="schedule-tab"
          className="group-content"
        >
          <ScheduleTab
            groupId={Number(id)}
            canManageMembers={!!(displayMembership?.is_group_admin || displayMembership?.is_site_admin)}
            currentUserId={user?.id ?? 0}
          />
        </div>
      )}

      {/* Announcement Form Modal */}
      <Modal
        isOpen={showAnnouncementForm}
        onClose={() => setShowAnnouncementForm(false)}
        title="Post Announcement"
      >
        <AnnouncementForm
          groupId={Number(id)}
          onSuccess={handleAnnouncementSuccess}
          onCancel={() => setShowAnnouncementForm(false)}
        />
      </Modal>

      {/* Delete Announcement Confirmation Dialog */}
      <ConfirmDialog
        isOpen={deleteConfirm.show}
        title="Delete Announcement?"
        message={`Are you sure you want to delete "${deleteConfirm.title}"? This action cannot be undone.`}
        confirmLabel="Delete"
        cancelLabel="Cancel"
        variant="danger"
        onConfirm={async () => {
          if (deleteConfirm.updateId !== null) {
            await handleDeleteAnnouncement(deleteConfirm.updateId);
          }
        }}
        onCancel={() => setDeleteConfirm({ show: false, updateId: null, title: '' })}
      />

      {/* Delete Skill Tag Confirmation Dialog */}
      <ConfirmDialog
        isOpen={deleteTagConfirm.show}
        title="Delete Skill Tag?"
        message={`Delete the "${deleteTagConfirm.tag?.name}" tag? It will be removed from all members in this group.`}
        confirmLabel="Delete"
        cancelLabel="Cancel"
        variant="danger"
        onConfirm={async () => {
          const tag = deleteTagConfirm.tag;
          setDeleteTagConfirm({ show: false, tag: null });
          if (!id || !tag) return;
          try {
            await groupsApi.deleteUserSkillTag(Number(id), tag.id);
            await loadMembers(Number(id));
            toast.showSuccess(`Skill tag "${tag.name}" deleted`);
          } catch {
            toast.showError('Failed to delete skill tag');
          }
        }}
        onCancel={() => setDeleteTagConfirm({ show: false, tag: null })}
      />

      {/* Upload Document Modal */}
      <Modal
        isOpen={showUploadModal}
        onClose={closeUploadModal}
        title="Upload Document"
      >
        <div className="form-group">
          <label htmlFor="doc-title">Title *</label>
          <input
            id="doc-title"
            type="text"
            value={docUploadTitle}
            onChange={(e) => setDocUploadTitle(e.target.value)}
            placeholder="Document title"
            maxLength={200}
            className="form-control"
          />
          {docUploadTitle.length > 0 && docUploadTitle.length < 2 && (
            <p className="form-error">Title must be at least 2 characters.</p>
          )}
        </div>
        <div className="form-group">
          <label htmlFor="doc-description">Description</label>
          <textarea
            id="doc-description"
            value={docUploadDescription}
            onChange={(e) => setDocUploadDescription(e.target.value)}
            placeholder="Optional description"
            maxLength={500}
            rows={3}
            className="form-control"
          />
        </div>
        <div className="form-group">
          <label htmlFor="doc-file">File * (.pdf, .docx, .xlsx — DOCX/XLSX will be converted to PDF)</label>
          <input
            ref={docFileInputRef}
            id="doc-file"
            type="file"
            accept=".pdf,.docx,.xlsx"
            onChange={(e) => setDocUploadFile(e.target.files?.[0] ?? null)}
            className="form-control"
          />
          {(docUploadFile?.size ?? 0) > 20 * 1024 * 1024 && (
            <p className="form-error">File exceeds the 20 MB limit.</p>
          )}
        </div>
        <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.5rem' }}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={docUploading || docUploadTitle.length < 2 || !docUploadFile || (docUploadFile?.size ?? 0) > 20 * 1024 * 1024}
            onClick={async () => {
              if (!id || !docUploadFile) return;
              setDocUploading(true);
              try {
                const formData = new FormData();
                formData.append('title', docUploadTitle);
                formData.append('description', docUploadDescription);
                formData.append('file', docUploadFile);
                await groupDocumentsApi.upload(Number(id), formData);
                closeUploadModal();
                await loadDocuments(Number(id));
                toast.showSuccess('Document uploaded successfully');
              } catch (err: unknown) {
                const axiosError = err as { response?: { data?: { error?: string } } };
                toast.showError(axiosError?.response?.data?.error || 'Failed to upload document');
              } finally {
                setDocUploading(false);
              }
            }}
          >
            {docUploading ? 'Uploading...' : 'Upload Document'}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={closeUploadModal}
          >
            Cancel
          </button>
        </div>
      </Modal>

      <ConfirmDialog
        isOpen={docDeleteConfirm.show}
        title="Delete Document"
        message={`Are you sure you want to delete "${docDeleteConfirm.doc?.title}"? This action cannot be undone.`}
        confirmLabel="Delete"
        cancelLabel="Cancel"
        variant="danger"
        onConfirm={async () => {
          const doc = docDeleteConfirm.doc;
          setDocDeleteConfirm({ show: false, doc: null });
          if (!id || !doc) return;
          try {
            await groupDocumentsApi.delete(Number(id), doc.id);
            await loadDocuments(Number(id));
            toast.showSuccess('Document deleted successfully');
          } catch {
            toast.showError('Failed to delete document');
          }
        }}
        onCancel={() => setDocDeleteConfirm({ show: false, doc: null })}
      />
    </div>
  );
};

export default GroupPage;
