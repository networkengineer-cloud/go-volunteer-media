import React, { useEffect, useState, useRef, useCallback, useMemo, Suspense, lazy } from 'react';
import { useParams, Link, useNavigate, useSearchParams } from 'react-router-dom';
import { animalsApi, animalCommentsApi, commentTagsApi, groupsApi, scriptsApi } from '../api/client';
import type { Animal, AnimalComment, CommentTag, CommentHistory, Group, GroupMembership, SessionMetadata, Script } from '../api/client';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';
import { formatCalendarDate, formatQuarantineEndDate, calculateAge, formatAge } from '../utils/dateUtils';
import { formatDisplayName } from '../utils/formatName';
import { formatAnimalStatus } from '../utils/animalUtils';
import QuarantineApprovalBadge from '../components/QuarantineApprovalBadge';
import EmptyState from '../components/EmptyState';
import SkeletonLoader from '../components/SkeletonLoader';
import ErrorState from '../components/ErrorState';
import ConfirmDialog from '../components/ConfirmDialog';
import { useConfirmDialog } from '../hooks/useConfirmDialog';
import ProtocolViewerErrorBoundary from '../components/ProtocolViewerErrorBoundary';
import { isModuleLoadError } from '../utils/moduleLoadError';
import { ScriptViewer } from '../components/ScriptsList';
import SessionReportForm from '../components/SessionReportForm';
import SessionCommentDisplay from '../components/SessionCommentDisplay';
import CommentHistoryModal from '../components/CommentHistoryModal';
import Modal from '../components/Modal';
import './AnimalDetailPage.css';
import '../components/ScriptsList.css';

// Lazy load ProtocolViewer to reduce initial bundle size (~350KB savings)
const ProtocolViewer = lazy(() => import('../components/ProtocolViewer'));

// Shared by scrollToComments' 'top' case and the deep-link locate effect —
// both ultimately just want to smooth-scroll a specific element into view.
const scrollElementIntoView = (el: Element | null, block: ScrollLogicalPosition) => {
  el?.scrollIntoView({ behavior: 'smooth', block });
};

const AnimalDetailPage: React.FC = () => {
  const { groupId, id } = useParams<{ groupId: string; id: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { isAdmin, user } = useAuth();
  const toast = useToast();
  const [animal, setAnimal] = useState<Animal | null>(null);
  const [group, setGroup] = useState<Group | null>(null);
  const [membership, setMembership] = useState<GroupMembership | null>(null);
  const [comments, setComments] = useState<AnimalComment[]>([]);
  const [deletedComments, setDeletedComments] = useState<AnimalComment[]>([]);
  const [showDeleted, setShowDeleted] = useState(false);
  const animalDeletedComments = useMemo(
    () => deletedComments.filter(dc => dc.animal_id === Number(id)),
    [deletedComments, id]
  );
  const [availableTags, setAvailableTags] = useState<CommentTag[]>([]);
  const [filterTags, setFilterTags] = useState<string[]>([]); // Tags selected for filtering
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [showCommentForm, setShowCommentForm] = useState(true);
  const [editingCommentId, setEditingCommentId] = useState<number | null>(null);
  const [error, setError] = useState<string>('');
  const [commentHistory, setCommentHistory] = useState<CommentHistory[]>([]);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  
  // Pagination state
  const [totalComments, setTotalComments] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc'); // Default: newest first
  const [showScrollToTop, setShowScrollToTop] = useState(false);
  const { confirmDialog, openConfirmDialog, closeConfirmDialog } = useConfirmDialog();
  const [showProtocolModal, setShowProtocolModal] = useState(false);
  const [viewingScript, setViewingScript] = useState<Script | null>(null);
  const [manageScriptsOpen, setManageScriptsOpen] = useState(false);
  const [groupScripts, setGroupScripts] = useState<Script[]>([]);
  const [savingScripts, setSavingScripts] = useState(false);
  const [selectedScriptIds, setSelectedScriptIds] = useState<Set<number>>(new Set());
  const [trainerNotesExpanded, setTrainerNotesExpanded] = useState(false);
  const [scriptFilter, setScriptFilter] = useState('');
  const commentsTopRef = useRef<HTMLDivElement>(null);
  const COMMENTS_PER_PAGE = 10;
  const commentsRequestIdRef = useRef(0);
  // Tracks the global offset immediately following the last loaded page,
  // i.e. where the next "load more" or delta fetch should start. comments
  // .length can't be used for this: once the deep-link locate effect jumps
  // straight to a later page (see MAX_COMMENTS_LIMIT below), comments holds
  // only that page's rows, not everything from offset 0, so its length no
  // longer corresponds to a global offset.
  const commentsOffsetRef = useRef(0);

  // Deep-link support from search results (GroupSearch links to
  // `?comment=<id>`): locatedCommentIdRef tracks whether *this* comment id
  // has already been located (either found in an already-loaded page, or
  // looked up via animalCommentsApi.getPosition and fetched), distinct from
  // highlightedCommentId (which drives the CSS highlight and is cleared
  // after the highlight fades).
  const highlightCommentParam = searchParams.get('comment');
  const highlightCommentId = highlightCommentParam !== null && !Number.isNaN(Number(highlightCommentParam))
    ? Number(highlightCommentParam)
    : null;
  const [highlightedCommentId, setHighlightedCommentId] = useState<number | null>(null);
  const locatedCommentIdRef = useRef<number | null>(null);
  // Tracks which highlightCommentId the filter-clear effect below has
  // already run for, so it only clears filterTags once per deep-linked id
  // rather than on every render.
  const clearedFilterForDeepLinkRef = useRef<number | null>(null);
  // The backend's GetAnimalComments caps `limit` at 100 — fetching from
  // offset 0 up to a comment deeper than that would silently get clamped
  // and never actually reach it (see the locate effect below).
  const MAX_COMMENTS_LIMIT = 100;
  // Guards the locate effect against concluding "not on this page, ask the
  // backend where it is" before the very first comments fetch for this
  // animal has even landed — comments starts as [] on every mount, which
  // looks identical to "genuinely not found" unless this is checked too.
  const initialCommentsLoadedRef = useRef(false);
  // Guards the locate effect's own async lookup against concurrent starts.
  // Deliberately a ref, not the `loadingMore` state: the effect used to gate
  // on `loadingMore` itself while also being the one setting it, which put
  // `loadingMore` in the effect's own dependency array — the effect's
  // `setLoadingMore(true)` then triggered React to tear the effect down
  // (running its cleanup, which cancelled the in-flight lookup) and re-run
  // it before the request could resolve, permanently stranding
  // `loadingMore` at `true`. A ref sidesteps that: it's read/written for
  // re-entrancy control without being a reactive dependency.
  const locatingRef = useRef(false);

  const loadComments = useCallback(async (
    gId: number,
    animalId: number,
    filter: string,
    offset: number = 0,
    order: 'asc' | 'desc' = 'desc',
    append: boolean = false,
    limitOverride?: number
  ) => {
    // Several effects can independently call loadComments close together
    // (the initial-mount load and the filterTags/sortOrder effect both fire
    // on mount; the deep-link locate effect can also overlap with either).
    // Requests aren't guaranteed to resolve in the order they were issued,
    // so a stale response applying after a newer one would silently clobber
    // it (e.g. an appended page getting wiped by a slow-to-resolve initial
    // page-0 load). Track the latest issued request and drop any response
    // that isn't from it.
    const requestId = ++commentsRequestIdRef.current;
    try {
      const commentsRes = await animalCommentsApi.getAll(gId, animalId, {
        tagFilter: filter || undefined,
        limit: limitOverride ?? COMMENTS_PER_PAGE,
        offset,
        order
      });

      if (requestId !== commentsRequestIdRef.current) return;

      initialCommentsLoadedRef.current = true;

      if (append) {
        setComments(prev => [...prev, ...commentsRes.data.comments]);
      } else {
        setComments(commentsRes.data.comments);
      }
      commentsOffsetRef.current = offset + commentsRes.data.comments.length;

      setTotalComments(commentsRes.data.total);
      setHasMore(commentsRes.data.hasMore);
    } catch (error) {
      if (requestId !== commentsRequestIdRef.current) return;
      console.error('Failed to load comments:', error);
      toast.showError('Failed to load comments. Please try again.');
    }
  }, [toast, COMMENTS_PER_PAGE]);

  const loadTags = useCallback(async (gId: number) => {
    try {
      const res = await commentTagsApi.getAll(gId);
      setAvailableTags(res.data);
    } catch (error) {
      console.error('Failed to load tags:', error);
    }
  }, []);

  const loadDeletedComments = useCallback(async (gId: number) => {
    if (!isAdmin) return;
    try {
      const res = await animalCommentsApi.getDeleted(gId);
      console.log('Deleted comments loaded:', res.data);
      setDeletedComments(res.data || []);
    } catch (error) {
      console.error('Failed to load deleted comments:', error);
      setDeletedComments([]);
    }
  }, [isAdmin]);

  const handleDeleteComment = (commentId: number) => {
    if (!groupId || !id) return;
    openConfirmDialog(
      'Delete Comment',
      'Are you sure you want to delete this comment?',
      async () => {
        try {
          await animalCommentsApi.delete(Number(groupId), Number(id), commentId);
          toast.showSuccess('Comment deleted successfully');
          await loadComments(Number(groupId), Number(id), filterTags.join(','), 0, sortOrder, false);
          if (isAdmin) {
            await loadDeletedComments(Number(groupId));
          }
        } catch (error) {
          console.error('Failed to delete comment:', error);
          toast.showError('Failed to delete comment. Please try again.');
        }
      },
    );
  };

  const loadGroupData = useCallback(async (gId: number) => {
    try {
      const [groupRes, membershipRes] = await Promise.all([
        groupsApi.getById(gId),
        groupsApi.getMembership(gId)
      ]);
      setGroup(groupRes.data);
      setMembership(membershipRes.data);
    } catch (error) {
      console.error('Failed to load group data:', error);
    }
  }, []);

  const loadAnimalData = useCallback(async (gId: number, animalId: number) => {
    try {
      setError('');
      const animalRes = await animalsApi.getById(gId, animalId);
      setAnimal(animalRes.data);
      // Comments are loaded by the filterTags/sortOrder effect below, which
      // already re-fires on mount and on groupId/id changes — calling
      // loadComments here too used to fire a redundant, un-coordinated
      // second fetch for the same page every time this ran, which could
      // resolve out of order and clobber state from a legitimate later
      // request (e.g. the deep-link pagination effect's appended page).
      //
      // Dropping that loadComments call also (as a side effect, not the
      // point) made this function's identity stable across sortOrder
      // changes, which used to indirectly refetch group/tags/deleted-comments
      // via the mount effect below whenever sort was toggled — group
      // membership, tags, and deleted comments don't depend on comment sort
      // order, so no longer refreshing them on a sort toggle is intentional,
      // not a regression to restore.
    } catch (error: unknown) {
      console.error('Failed to load animal data:', error);
      const errorMsg = (error as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Failed to load animal information. Please try again.';
      setError(errorMsg);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (groupId && id) {
      loadAnimalData(Number(groupId), Number(id));
      loadGroupData(Number(groupId));
      loadTags(Number(groupId));
      if (isAdmin) {
        loadDeletedComments(Number(groupId));
      }
    }
  }, [groupId, id, loadAnimalData, loadGroupData, loadTags, isAdmin, loadDeletedComments]);

  useEffect(() => {
    setShowDeleted(false);
    initialCommentsLoadedRef.current = false;
    commentsOffsetRef.current = 0;
    // Deep-link locate state is scoped to a specific comment id, but that id
    // could coincidentally match a comment id still relevant to a
    // *different* animal after navigating here without a full remount (e.g.
    // clicking another animal's link while `?comment=<id>` happens to repeat
    // a value already recorded). Reset so the locate effect re-evaluates
    // fresh for the new animal instead of short-circuiting on stale state.
    locatedCommentIdRef.current = null;
    clearedFilterForDeepLinkRef.current = null;
  }, [id]);

  useEffect(() => {
    // Gated on `animal` so a failed/forbidden animal fetch (loadAnimalData
    // never calling setAnimal) doesn't also fire a doomed GetAnimalComments
    // request and surface a second, redundant error toast for the same bad id.
    if (!groupId || !id || !animal) return;
    const tagFilterString = filterTags.join(',');
    loadComments(Number(groupId), Number(id), tagFilterString, 0, sortOrder);
  }, [filterTags, groupId, id, loadComments, sortOrder, animal]);

  useEffect(() => {
    const handleScroll = () => {
      setShowScrollToTop(window.scrollY > 500);
    };
    window.addEventListener('scroll', handleScroll);
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  const handleSubmitComment = async (content: string, imageUrl: string, tagIds: number[], metadata?: SessionMetadata) => {
    if (!content.trim() && !imageUrl) {
      toast.showWarning('Please write a comment');
      return;
    }

    setSubmitting(true);
    try {
      const newComment = await animalCommentsApi.create(
        Number(groupId),
        Number(id),
        content,
        imageUrl,
        tagIds.length > 0 ? tagIds : undefined,
        metadata
      );
      
      // Add new comment to the beginning or end based on sort order
      if (sortOrder === 'desc') {
        setComments([newComment.data, ...comments]);
      } else {
        setComments([...comments, newComment.data]);
      }
      // One more item is now in `comments` without having gone through
      // loadComments, so commentsOffsetRef must advance to match — otherwise
      // it stays stale and the next "Load More" re-fetches an already-shown
      // comment (see the desc-order shift this causes).
      commentsOffsetRef.current += 1;

      setTotalComments(prev => prev + 1);
      toast.showSuccess('Comment posted successfully!');
    } catch (error: unknown) {
      console.error('Failed to post comment:', error);
      const errorMsg = (error as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Failed to post comment. Please try again.';
      toast.showError(errorMsg);
      throw error; // Re-throw so SessionReportForm doesn't reset on error
    } finally {
      setSubmitting(false);
    }
  };

  const handleEditComment = (commentId: number) => {
    setEditingCommentId(commentId);
    setShowCommentForm(false); // Hide the new comment form when editing
  };

  const handleUpdateComment = async (content: string, imageUrl: string, tagIds: number[], metadata?: SessionMetadata) => {
    if (!editingCommentId) return;
    
    if (!content.trim() && !imageUrl) {
      toast.showWarning('Please write a comment');
      return;
    }

    setSubmitting(true);
    try {
      const updatedComment = await animalCommentsApi.update(
        Number(groupId),
        Number(id),
        editingCommentId,
        content,
        imageUrl,
        tagIds.length > 0 ? tagIds : undefined,
        metadata
      );
      
      // Update the comment in the local state
      setComments(comments.map(c => c.id === editingCommentId ? updatedComment.data : c));
      
      // Exit edit mode
      setEditingCommentId(null);
      setShowCommentForm(true);
      
      toast.showSuccess('Comment updated successfully!');
    } catch (error: unknown) {
      console.error('Failed to update comment:', error);
      const errorMsg = (error as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Failed to update comment. Please try again.';
      toast.showError(errorMsg);
      throw error;
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelEdit = () => {
    setEditingCommentId(null);
    setShowCommentForm(true);
  };

  const handleViewHistory = async (commentId: number) => {
    try {
      const response = await animalCommentsApi.getHistory(Number(groupId), Number(id), commentId);
      setCommentHistory(response.data);
      setShowHistoryModal(true);
    } catch (error: unknown) {
      console.error('Failed to load comment history:', error);
      const errorMsg = (error as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Failed to load comment history';
      toast.showError(errorMsg);
    }
  };

  const handleEdit = () => {
    navigate(`/groups/${groupId}/animals/${id}`);
  };

  const handleLoadMore = async () => {
    if (!groupId || !id || loadingMore || !hasMore) return;
    
    setLoadingMore(true);
    try {
      const tagFilterString = filterTags.join(',');
      await loadComments(
        Number(groupId),
        Number(id),
        tagFilterString,
        commentsOffsetRef.current,
        sortOrder,
        true // append
      );
    } finally {
      setLoadingMore(false);
    }
  };

  // A deep-linked comment should be reachable regardless of whatever tag
  // filter happens to be active in this mounted instance — the whole point
  // of following a search result is to see that specific comment. Clear any
  // active filter once per highlightCommentId rather than letting the
  // locate effect below silently page forever against a filter that
  // excludes the target.
  useEffect(() => {
    if (highlightCommentId === null || clearedFilterForDeepLinkRef.current === highlightCommentId) return;
    clearedFilterForDeepLinkRef.current = highlightCommentId;
    setFilterTags((prev) => (prev.length > 0 ? [] : prev));
  }, [highlightCommentId]);

  // Locate a comment deep-linked from search: if it's already on a
  // loaded page, scroll to and briefly highlight it directly. Otherwise ask
  // the backend which page it's on (animalCommentsApi.getPosition) and fetch
  // straight to that page in one request, rather than paging through every
  // prior page client-side just to find it. Waits for filterTags to
  // actually be cleared (see above) before asking, so it isn't located
  // relative to a filter that's about to change out from under it.
  useEffect(() => {
    if (highlightCommentId === null || !groupId || !id) return;
    if (locatedCommentIdRef.current === highlightCommentId) return;

    const target = comments.find((c) => c.id === highlightCommentId);
    if (target) {
      locatedCommentIdRef.current = highlightCommentId;
      scrollElementIntoView(document.getElementById(`comment-${highlightCommentId}`), 'center');
      setHighlightedCommentId(highlightCommentId);
      return;
    }

    // comments starts as [] on every mount — until the first real fetch for
    // this animal has landed, "not found above" doesn't mean "not on this
    // page," just "haven't loaded a page yet." Wait rather than firing a
    // position lookup that the normal first-page load would make redundant.
    if (!initialCommentsLoadedRef.current) return;
    // locatingRef (a ref, not the loadingMore *state*) guards re-entrancy
    // here. loadingMore used to be read directly for this guard, which put
    // it in this effect's own dependency array — but this effect is also
    // what calls setLoadingMore(true), so that self-triggered re-run tore
    // the effect down (cancelling the in-flight lookup via cleanup) before
    // the request could resolve, permanently stranding loadingMore at true.
    // A ref sidesteps the problem: it's mutated for control flow without
    // being reactive, so setting it doesn't cause React to re-run this
    // effect.
    if (filterTags.length > 0 || locatingRef.current) return;

    let cancelled = false;
    locatingRef.current = true;
    setLoadingMore(true);
    (async () => {
      try {
        const res = await animalCommentsApi.getPosition(Number(groupId), Number(id), highlightCommentId, { order: sortOrder });
        if (cancelled) return;

        if (!res.data.found) {
          locatedCommentIdRef.current = highlightCommentId;
          toast.showWarning("That comment couldn't be found — it may have been deleted.");
          return;
        }

        const targetPage = Math.floor(res.data.offset / COMMENTS_PER_PAGE);
        const limitNeeded = (targetPage + 1) * COMMENTS_PER_PAGE;
        if (limitNeeded <= MAX_COMMENTS_LIMIT) {
          // Fetch only the rows not already loaded and append them, rather
          // than re-fetching (and re-rendering) offset 0 through
          // limitNeeded every time — commentsOffsetRef.current is where the
          // currently-loaded range actually ends.
          const alreadyLoaded = commentsOffsetRef.current;
          if (limitNeeded > alreadyLoaded) {
            await loadComments(Number(groupId), Number(id), '', alreadyLoaded, sortOrder, true, limitNeeded - alreadyLoaded);
          }
        } else {
          // Too deep to fetch from the start in one request — jump to the
          // comment's own page instead, trading one-shot access to earlier
          // comments for a bounded request size. loadComments records the
          // resulting range in commentsOffsetRef, so a later "Load More"
          // continues correctly from this new base instead of assuming the
          // list still starts at offset 0.
          await loadComments(Number(groupId), Number(id), '', targetPage * COMMENTS_PER_PAGE, sortOrder, false);
        }
      } catch (error) {
        if (cancelled) return;
        locatedCommentIdRef.current = highlightCommentId;
        console.error('Failed to locate deep-linked comment:', error);
        toast.showWarning("That comment couldn't be found — it may have been deleted.");
      } finally {
        if (!cancelled) {
          locatingRef.current = false;
          setLoadingMore(false);
        }
      }
    })();

    // Also resets locatingRef/loadingMore synchronously (not just via the
    // async branch's own finally): if a real dependency change cancels this
    // run mid-flight, the busy state must clear here too, or a fresh
    // invocation that doesn't start a new lookup (e.g. it finds the target
    // already loaded) would otherwise see locatingRef still true and the
    // "Load More" button would stay disabled indefinitely. Both paths
    // resetting the same values to false is idempotent — no conflict.
    return () => {
      cancelled = true;
      locatingRef.current = false;
      setLoadingMore(false);
    };
  }, [comments, highlightCommentId, groupId, id, sortOrder, filterTags, loadComments, toast]);

  // Clears the highlight after its fade animation finishes. Kept as its own
  // effect, keyed only on highlightedCommentId, so an unrelated comments
  // change during the fade window (e.g. someone posts a new comment) can't
  // make React re-run the effect above, cancel this timeout via its cleanup,
  // and then short-circuit on locatedCommentIdRef without rescheduling —
  // which would leave the highlight stuck on indefinitely.
  useEffect(() => {
    if (highlightedCommentId === null) return;
    const timeout = setTimeout(() => setHighlightedCommentId(null), 2500);
    return () => clearTimeout(timeout);
  }, [highlightedCommentId]);

  const handleSortChange = () => {
    const newOrder = sortOrder === 'desc' ? 'asc' : 'desc';
    setSortOrder(newOrder);
  };

  const getCommentDateRange = () => {
    if (comments.length === 0) return null;
    const dates = comments.map(c => new Date(c.created_at));
    const oldest = new Date(Math.min(...dates.map(d => d.getTime())));
    const newest = new Date(Math.max(...dates.map(d => d.getTime())));
    return { oldest, newest };
  };

  const scrollToComments = (position: 'top' | 'bottom') => {
    if (position === 'top' && commentsTopRef.current) {
      scrollElementIntoView(commentsTopRef.current, 'start');
    } else {
      window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
    }
  };

  const handleExportComments = async () => {
    try {
      const tagFilterString = filterTags.length > 0 ? filterTags.join(',') : undefined;
      const response = await animalsApi.exportCommentsCSV(
        Number(groupId),
        Number(id),
        tagFilterString
      );
      
      // Create download link
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement('a');
      link.href = url;
      const filterSuffix = filterTags.length > 0 ? `-filtered-${filterTags.join('-')}` : '';
      link.setAttribute('download', `${animal?.name || 'animal'}-comments${filterSuffix}.csv`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
      toast.showSuccess('Comments exported successfully!');
    } catch (error) {
      console.error('Failed to export comments CSV:', error);
      toast.showError('Failed to export comments. Please try again.');
    }
  };

  const handleOpenProtocolDocument = () => {
    if (!animal?.protocol_document_url) return;
    setShowProtocolModal(true);
  };

  const handleCloseProtocolModal = () => {
    setShowProtocolModal(false);
  };

  if (loading) {
    return (
      <div className="animal-detail-page">
        <div className="animal-detail-container">
          <SkeletonLoader variant="text" width="150px" />
          <div className="animal-header">
            <div className="animal-main-info">
              <SkeletonLoader variant="rectangular" height="400px" />
              <div className="animal-details">
                <SkeletonLoader variant="text" width="60%" height="2rem" />
                <SkeletonLoader variant="text" width="40%" />
                <SkeletonLoader variant="text" width="80%" />
              </div>
            </div>
          </div>
          <div className="comments-section">
            <SkeletonLoader variant="text" width="200px" height="1.5rem" />
            <div className="skeleton-list">
              <SkeletonLoader variant="comment" count={3} />
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (error || !animal) {
    return (
      <div className="animal-detail-page">
        <div className="animal-detail-container">
          <ErrorState
            title={error ? 'Unable to Load Animal' : 'Animal Not Found'}
            message={error || 'The animal you\'re looking for doesn\'t exist or you don\'t have permission to view it.'}
            onRetry={error ? () => {
              setLoading(true);
              loadAnimalData(Number(groupId), Number(id));
            } : undefined}
            onGoBack={() => navigate(`/groups/${groupId}`)}
            goBackLabel="Back to Group"
          />
        </div>
      </div>
    );
  }

  const { years: animalAgeYears, months: animalAgeMonths } = calculateAge(animal.estimated_birth_date, animal.age);
  const animalAgeLabel = formatAge(animalAgeYears, animalAgeMonths);

  return (
    <div className="animal-detail-page">
      <div className="animal-detail-container">
        {/* Breadcrumb Navigation */}
        <nav className="breadcrumb" aria-label="Breadcrumb">
          <ol className="breadcrumb-list">
            <li className="breadcrumb-item">
              <Link to="/dashboard" className="breadcrumb-link">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                  <polyline points="9 22 9 12 15 12 15 22" />
                </svg>
                <span className="sr-only">Home</span>
              </Link>
            </li>
            <li className="breadcrumb-separator" aria-hidden="true">›</li>
            <li className="breadcrumb-item">
              <Link to={`/groups/${groupId}`} className="breadcrumb-link">
                {group?.name || 'Group'}
              </Link>
            </li>
            <li className="breadcrumb-separator" aria-hidden="true">›</li>
            <li className="breadcrumb-item">
              <Link to={`/groups/${groupId}?view=animals`} className="breadcrumb-link">
                Animals
              </Link>
            </li>
            <li className="breadcrumb-separator" aria-hidden="true">›</li>
            <li className="breadcrumb-item">
              <span className="breadcrumb-current" aria-current="page">
                {animal.name}
              </span>
            </li>
          </ol>
        </nav>

        <div className="animal-header">
          <div className="animal-main-info">
            {animal.image_url && (
              <img
                src={animal.image_url}
                alt={animal.name}
                className="animal-main-image"
              />
            )}
            <div className="animal-details">
              <h1>{animal.name}</h1>
              <p className="animal-meta">
                {animal.breed && `${animal.breed} \u2022 `}{animalAgeLabel} {'\u2022'} ID: {animal.id}
              </p>
              <div className="status-badges">
                <span className={`status ${animal.status}`}>{formatAnimalStatus(animal.status)}</span>
              </div>
              {animal.status === 'bite_quarantine' && animal.quarantine_start_date && (
                <div className="quarantine-info">
                  <p className="quarantine-notice">
                    <strong>⚠️ Bite Quarantine</strong>
                  </p>
                  <p className="quarantine-dates">
                    Start: {formatCalendarDate(animal.quarantine_start_date, 'long')}
                  </p>
                  <p className="quarantine-dates">
                    End: {formatQuarantineEndDate(animal, 'long')}
                  </p>
                  {animal.quarantine_incident_details && (
                    <div className="quarantine-incident">
                      <p className="quarantine-incident-label"><strong>Incident Details</strong></p>
                      <p className="quarantine-incident-text">{animal.quarantine_incident_details}</p>
                    </div>
                  )}
                  <div className="quarantine-permission-row">
                    <span className="quarantine-permission-label" aria-hidden="true">Permission:</span>
                    <QuarantineApprovalBadge status={animal.quarantine_approval_status} />
                  </div>
                </div>
              )}
              {animal.description && (
                <p className="animal-description">{animal.description}</p>
              )}
              
              {/* Animal Tags Section */}
              {animal.tags && animal.tags.length > 0 && (
                <div className="animal-tags-section">
                  <h3>Tags</h3>
                  <div className="animal-tags-list">
                    {animal.tags.map(tag => (
                      <span
                        key={tag.id}
                        className="animal-tag"
                        style={{ backgroundColor: tag.color }}
                        title={tag.category}
                      >
                        {tag.name}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* BQ History Section */}
              {animal.bq_incidents && animal.bq_incidents.length > 0 && (
                <details className="bq-history-section">
                  <summary className="bq-history-summary">
                    <strong>Bite Quarantine History</strong>
                    <span className="bq-history-count">({animal.bq_incidents.length})</span>
                  </summary>
                  <div className="bq-history-list">
                    {[...animal.bq_incidents]
                      .sort((a, b) => new Date(b.start_date).getTime() - new Date(a.start_date).getTime())
                      .map((episode) => (
                        <div key={episode.id} className="bq-history-item">
                          <p className="bq-history-dates">
                            {formatCalendarDate(episode.start_date, 'long')}
                            {' – '}
                            {episode.end_date ? formatCalendarDate(episode.end_date, 'long') : 'end date unknown'}
                          </p>
                          {episode.incident_details && (
                            <p className="bq-history-details">{episode.incident_details}</p>
                          )}
                        </div>
                      ))}
                  </div>
                </details>
              )}

              {/* Name History Section */}
              {animal.name_history && animal.name_history.length > 0 && (
                <div className="name-history-section">
                  <h3>Previous Names</h3>
                  <div className="name-history-list">
                    {animal.name_history.map((history) => (
                      <div key={history.id} className="name-history-item">
                        <span className="name-history-old">{history.old_name}</span>
                        <span className="name-history-arrow">→</span>
                        <span className="name-history-new">{history.new_name}</span>
                        <span className="name-history-date">
                          {new Date(history.created_at).toLocaleDateString('en-US', { 
                            month: 'short', 
                            day: 'numeric', 
                            year: 'numeric' 
                          })}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Protocol Document Section */}
              {animal.protocol_document_url && animal.protocol_document_name && (
                <div className="protocol-document-section">
                  <h3>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" style={{ marginRight: '0.4rem', verticalAlign: 'text-bottom' }}>
                      <path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" />
                      <rect x="9" y="3" width="6" height="4" rx="1" ry="1" />
                      <line x1="9" y1="12" x2="15" y2="12" />
                      <line x1="9" y1="16" x2="13" y2="16" />
                    </svg>
                    Protocol Document
                  </h3>
                  <div className="protocol-document-card">
                    <span className="protocol-document-icon" aria-hidden="true">
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                        <polyline points="14 2 14 8 20 8" />
                        <line x1="16" y1="13" x2="8" y2="13" />
                        <line x1="16" y1="17" x2="8" y2="17" />
                      </svg>
                    </span>
                    <div className="protocol-document-details">
                      <span className="protocol-document-name">{animal.protocol_document_name}</span>
                      {animal.protocol_document_size && (
                        <span className="protocol-document-size">
                          {(animal.protocol_document_size / 1024 / 1024).toFixed(2)} MB
                        </span>
                      )}
                    </div>
                    <button
                      onClick={handleOpenProtocolDocument}
                      className="btn-view-document"
                      title="View protocol document"
                      aria-label="View protocol document"
                    >
                      View Protocol →
                    </button>
                  </div>
                </div>
              )}

              {/* Protocol Scripts Section */}
              {group?.has_protocols && (
                <div className="protocol-document-section">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                    <h3 style={{ margin: 0 }}>
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" style={{ marginRight: '0.4rem', verticalAlign: 'text-bottom' }}>
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                        <polyline points="14 2 14 8 20 8" />
                      </svg>
                      Scripts
                    </h3>
                    {(isAdmin || membership?.is_group_admin || membership?.is_site_admin) && (
                      <button
                        className="btn-manage-scripts"
                        onClick={async () => {
                          try {
                            const res = await scriptsApi.getAll(Number(groupId));
                            setGroupScripts(res.data);
                            setSelectedScriptIds(new Set((animal.scripts || []).map((s) => s.id)));
                            setScriptFilter('');
                            setManageScriptsOpen(true);
                          } catch {
                            toast.showError('Failed to load group scripts');
                          }
                        }}
                        aria-label="Manage scripts for this animal"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                          <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                          <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                        </svg>
                        Edit
                      </button>
                    )}
                  </div>
                  {(animal.scripts || []).length === 0 ? (
                    <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', margin: 0 }}>No scripts assigned to this animal yet.</p>
                  ) : (
                    <div className="script-list">
                      {(animal.scripts || []).map((script, idx) => (
                        <button
                          key={script.id}
                          className="script-list-row"
                          onClick={() => setViewingScript(script)}
                          aria-label={`View ${script.title}`}
                          style={idx === 0 ? { borderTop: 'none' } : undefined}
                        >
                          <span className="script-list-icon" aria-hidden="true">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                              <polyline points="14 2 14 8 20 8" />
                            </svg>
                          </span>
                          <span className="script-list-info">
                            <span className="script-list-title">{script.title}</span>
                            {script.description && (
                              <span className="script-list-desc">{script.description}</span>
                            )}
                          </span>
                          <span className="script-list-chevron" aria-hidden="true">›</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Trainer Notes Section (collapsed by default) */}
              {animal.trainer_notes && (
                <div className="trainer-notes-section">
                  <button
                    className={`trainer-notes-toggle ${trainerNotesExpanded ? 'expanded' : ''}`}
                    onClick={() => setTrainerNotesExpanded(!trainerNotesExpanded)}
                    aria-expanded={trainerNotesExpanded}
                    aria-controls="trainer-notes-content"
                  >
                    <span className="trainer-notes-icon">{trainerNotesExpanded ? '▼' : '▶'}</span>
                    <h3>🐾 Meet With Trainer Notes</h3>
                  </button>
                  {trainerNotesExpanded && (
                    <div id="trainer-notes-content" className="trainer-notes-content">
                      <p>{animal.trainer_notes}</p>
                    </div>
                  )}
                </div>
              )}
              
              <div className="animal-action-buttons">
                <Link 
                  to={`/groups/${groupId}/animals/${id}/photos`} 
                  className="btn-view-gallery-large"
                  title="View and manage animal photos"
                >
                  📷 Photo Gallery
                </Link>
                
                {(isAdmin || membership?.is_group_admin) && (
                  <button onClick={handleEdit} className="btn-edit">
                    Edit Animal Details
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="comments-section" ref={commentsTopRef}>
          <div className="comments-header">
            <div className="comments-header-title">
              <h2>Comments</h2>
              {totalComments > 20 && getCommentDateRange() && (
                <span className="date-range-info">
                  Showing activity from {getCommentDateRange()?.oldest.toLocaleDateString('en-US', { month: 'short', year: 'numeric' })} to {getCommentDateRange()?.newest.toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}
                </span>
              )}
            </div>
            <div className="comments-header-actions">
              {isAdmin && (
                <button
                  onClick={handleExportComments}
                  className="btn-export"
                  title="Export comments to CSV"
                >
                  📥 Export Comments
                </button>
              )}
              <button
                onClick={() => setShowCommentForm(!showCommentForm)}
                className="btn-toggle-form"
              >
                {showCommentForm ? '− Hide Comment Form' : '+ Add Comment'}
              </button>
              {comments.filter(c => c.image_url).length > 0 && (
                <Link to={`/groups/${groupId}/animals/${id}/photos`} className="btn-view-gallery">
                  📷 View All Photos ({comments.filter(c => c.image_url).length})
                </Link>
              )}
            </div>
          </div>

          {showCommentForm && (
            <SessionReportForm
              animalId={Number(id)}
              availableTags={availableTags}
              onSubmit={handleSubmitComment}
              submitting={submitting}
            />
          )}

          {/* Admin: Show Deleted Comments Toggle - HIGH VISIBILITY */}
          {isAdmin && animalDeletedComments.length > 0 && (
            <div style={{
              background: 'linear-gradient(135deg, rgba(239, 68, 68, 0.08) 0%, rgba(239, 68, 68, 0.04) 100%)',
              border: '2px solid #ef4444',
              padding: '1rem',
              borderRadius: '8px',
              marginBottom: '1.5rem',
              marginTop: '1rem'
            }}>
              <label style={{ display: 'flex', alignItems: 'center', cursor: 'pointer', gap: '0.75rem' }}>
                <input
                  id="show-deleted-comments"
                  type="checkbox"
                  checked={showDeleted}
                  onChange={() => setShowDeleted(!showDeleted)}
                  style={{ width: '20px', height: '20px', cursor: 'pointer', accentColor: '#ef4444' }}
                />
                <span style={{ fontWeight: 700, color: '#ef4444', fontSize: '1.05rem' }}>
                  🗑️ Show Deleted Comments ({animalDeletedComments.length})
                </span>
              </label>
            </div>
          )}

          {/* Deleted Comments Section */}
          {showDeleted && animalDeletedComments.length > 0 && (
            <div className="deleted-comments-section">
              <h3>🗑️ Deleted Comments (Admin Review)</h3>
              {animalDeletedComments.map((comment) => (
                <div key={comment.id} className="comment-card deleted-comment">
                  <div className="deleted-badge">🗑️ DELETED</div>
                  <div className="comment-header">
                    {comment.user?.id ? (
                      <Link to={`/users/${comment.user.id}/profile`} className="comment-author comment-author--link">
                        {formatDisplayName(comment.user)}
                      </Link>
                    ) : (
                      <span className="comment-author">{comment.user ? formatDisplayName(comment.user) : ''}</span>
                    )}
                    <span className="comment-date">
                      {new Date(comment.created_at).toLocaleDateString()} at{' '}
                      {new Date(comment.created_at).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                  {comment.tags && comment.tags.length > 0 && (
                    <div className="comment-tags">
                      {comment.tags.map((tag) => (
                        <span key={tag.id} className="tag-badge" style={{ backgroundColor: tag.color }}>
                          {tag.name}
                        </span>
                      ))}
                    </div>
                  )}
                  <SessionCommentDisplay comment={comment} />
                  {comment.image_url && (
                    <img
                      src={comment.image_url}
                      alt="Comment"
                      className="comment-image"
                    />
                  )}
                  <div className="comment-meta">
                    Deleted: {new Date(comment.deleted_at!).toLocaleDateString()}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="comments-controls">
            <div className="comments-count-and-sort">
              <span className="comments-count" aria-live="polite">
                {totalComments > 50 ? (
                  <>
                    <strong>{comments.length}</strong> of <strong>{totalComments}</strong> comments loaded
                    {hasMore && <span className="load-more-hint"> • Scroll down to load more</span>}
                  </>
                ) : (
                  <>Showing {comments.length} of {totalComments} comment{totalComments !== 1 ? 's' : ''}</>
                )}
              </span>
              <button
                onClick={handleSortChange}
                className="btn-sort"
                aria-label={`Sort comments ${sortOrder === 'desc' ? 'oldest first' : 'newest first'}`}
                title={`Currently showing ${sortOrder === 'desc' ? 'newest' : 'oldest'} first. Click to reverse`}
              >
                {sortOrder === 'desc' ? '↓ Newest First' : '↑ Oldest First'}
              </button>
            </div>

            <div className="tag-filters">
              <button
                className={filterTags.length === 0 ? 'tag-filter active' : 'tag-filter'}
                onClick={() => setFilterTags([])}
                aria-label="Show all comments"
              >
                All {filterTags.length === 0 && `(${totalComments})`}
              </button>
              {availableTags.map((tag) => {
                const isActive = filterTags.includes(tag.name);
                return (
                  <button
                    key={tag.id}
                    className={isActive ? 'tag-filter active' : 'tag-filter'}
                    style={{ 
                      borderColor: tag.color,
                      backgroundColor: isActive ? tag.color : 'transparent',
                      color: isActive ? 'white' : 'inherit'
                    }}
                    onClick={() => {
                      if (isActive) {
                        // Remove tag from filter
                        setFilterTags(filterTags.filter(t => t !== tag.name));
                      } else {
                        // Add tag to filter
                        setFilterTags([...filterTags, tag.name]);
                      }
                    }}
                    aria-label={`Filter by ${tag.name}`}
                    aria-pressed={isActive}
                  >
                    {tag.name}
                  </button>
                );
              })}
              {filterTags.length > 0 && (
                <span className="filter-hint">
                  Showing comments with: {filterTags.join(' OR ')}
                </span>
              )}
            </div>
          </div>

          <div className="comments-list">
            {comments.length === 0 ? (
              <EmptyState
                icon={
                  <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                    <line x1="9" y1="10" x2="15" y2="10" />
                    <line x1="9" y1="14" x2="13" y2="14" />
                  </svg>
                }
                title={`No updates yet for ${animal.name}`}
                description={`${animal.name} is waiting for their first comment! Share how your session went, upload a photo, or leave care notes for other volunteers.`}
                primaryAction={{
                  label: 'Add First Comment',
                  onClick: () => setShowCommentForm(true)
                }}
              />
            ) : (
              <>
                {comments.map((comment) => {
                  const isEditing = editingCommentId === comment.id;
                  const isCommentOwner = comment.user?.id === user?.id;
                  
                  return (
                    <div
                      key={comment.id}
                      id={`comment-${comment.id}`}
                      className={`comment-card ${isEditing ? 'editing' : ''} ${highlightedCommentId === comment.id ? 'comment-card--highlighted' : ''}`}
                    >
                      {isEditing ? (
                        // Inline editing form
                        <SessionReportForm
                          animalId={Number(id)}
                          availableTags={availableTags}
                          onSubmit={handleUpdateComment}
                          submitting={submitting}
                          editingComment={comment}
                          onCancelEdit={handleCancelEdit}
                        />
                      ) : (
                        <>
                          <div className="comment-header">
                            {comment.user?.id ? (
                              <Link to={`/users/${comment.user.id}/profile`} className="comment-author comment-author--link">
                                {formatDisplayName(comment.user)}
                              </Link>
                            ) : (
                              <span className="comment-author">{comment.user ? formatDisplayName(comment.user) : ''}</span>
                            )}
                            <span className="comment-date">
                              {new Date(comment.created_at).toLocaleDateString()} at{' '}
                              {new Date(comment.created_at).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                              {comment.is_edited && (
                                <span className="edited-badge" title={`Last edited: ${new Date(comment.updated_at).toLocaleString()}`}>
                                  (edited)
                                </span>
                              )}
                            </span>
                            <div className="comment-actions">
                              {(isAdmin || membership?.is_group_admin) && new Date(comment.created_at).getTime() !== new Date(comment.updated_at).getTime() && (
                                <button
                                  className="btn-view-history"
                                  onClick={() => handleViewHistory(comment.id)}
                                  title="View edit history"
                                  aria-label="View edit history"
                                >
                                  📜
                                </button>
                              )}
                              {isCommentOwner && (
                                <button
                                  className="btn-edit-comment"
                                  onClick={() => handleEditComment(comment.id)}
                                  title="Edit comment"
                                  aria-label="Edit comment"
                                >
                                  ✏️
                                </button>
                              )}
                              {(isAdmin || isCommentOwner) && (
                                <button
                                  className="btn-delete-comment"
                                  onClick={() => handleDeleteComment(comment.id)}
                                  title="Delete comment"
                                  aria-label="Delete comment"
                                >
                                  🗑️
                                </button>
                              )}
                            </div>
                          </div>
                          {comment.tags && comment.tags.length > 0 && (
                            <div className="comment-tags">
                              {comment.tags.map((tag) => (
                                <span key={tag.id} className="tag-badge" style={{ backgroundColor: tag.color }}>
                                  {tag.name}
                                </span>
                              ))}
                            </div>
                          )}
                          <SessionCommentDisplay comment={comment} />
                          {comment.image_url && (
                            <img
                              src={comment.image_url}
                              alt="Comment"
                              className="comment-image"
                            />
                          )}
                        </>
                      )}
                    </div>
                  );
                })}

                {hasMore && (
                  <div className="load-more-container">
                    {comments.length > 20 && (
                      <button
                        onClick={() => scrollToComments('top')}
                        className="btn-scroll-to-top-inline"
                        aria-label="Jump to top of comments"
                      >
                        ↑ Back to Top
                      </button>
                    )}
                    <button
                      onClick={handleLoadMore}
                      disabled={loadingMore}
                      className="btn-load-more"
                      aria-label="Load more comments"
                    >
                      {loadingMore ? (
                        <>
                          <span className="loading-spinner" aria-hidden="true"></span>
                          Loading...
                        </>
                      ) : (
                        <>
                          Load More Comments
                          <span className="remaining-count">
                            ({totalComments - commentsOffsetRef.current} more • {Math.ceil((totalComments - commentsOffsetRef.current) / COMMENTS_PER_PAGE)} pages)
                          </span>
                        </>
                      )}
                    </button>
                  </div>
                )}

                {!hasMore && comments.length > 0 && comments.length < totalComments && (
                  <div className="end-of-comments">
                    <span>🎉 You've reached the end of all comments</span>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* Floating scroll to top button */}
        {showScrollToTop && totalComments > 20 && (
          <button
            onClick={() => scrollToComments('top')}
            className="btn-scroll-to-top-floating"
            aria-label="Scroll to top of comments"
            title="Jump to top of comments"
          >
            ↑
          </button>
        )}

        {/* Protocol Document Modal */}
        {showProtocolModal && animal?.protocol_document_url && (
          <ProtocolViewerErrorBoundary onError={(error) => {
            console.error('Protocol viewer error:', error);
            toast.showError(
              isModuleLoadError(error)
                ? 'The app may have been updated. Reload the page to open the protocol.'
                : 'Failed to display protocol document. Please try downloading it.'
            );
          }}>
            <Suspense fallback={
              <div style={{
                position: 'fixed',
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                backgroundColor: 'rgba(0, 0, 0, 0.75)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 1000,
              }}>
                <div style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '1rem',
                  color: 'white',
                }}>
                  <span className="loading-spinner" aria-label="Loading protocol viewer"></span>
                  <p>Loading protocol viewer...</p>
                </div>
              </div>
            }>
              <ProtocolViewer
                documentUrl={animal.protocol_document_url}
                documentName={animal.protocol_document_name}
                onClose={handleCloseProtocolModal}
              />
            </Suspense>
          </ProtocolViewerErrorBoundary>
        )}

        {/* Script Viewer Modal */}
        <Modal
          isOpen={!!viewingScript}
          onClose={() => setViewingScript(null)}
          title={viewingScript?.title ?? ''}
          size="large"
        >
          {viewingScript && <ScriptViewer script={viewingScript} />}
        </Modal>

        {/* Manage Scripts Modal */}
        <Modal
          isOpen={manageScriptsOpen}
          onClose={() => { setManageScriptsOpen(false); setScriptFilter(''); }}
          title="Manage Scripts"
          size="medium"
        >
          {groupScripts.length > 0 && (
            <div style={{ marginBottom: '1rem' }}>
              <span className="manage-scripts-count">
                {selectedScriptIds.size} of {groupScripts.length} selected
              </span>
            </div>
          )}
          {groupScripts.length > 0 && (
            <div className="manage-scripts-search" style={{ marginBottom: '1rem' }}>
              <input
                type="search"
                className="manage-scripts-search-input"
                placeholder="Filter scripts…"
                value={scriptFilter}
                onChange={(e) => setScriptFilter(e.target.value)}
                aria-label="Filter scripts by name"
              />
            </div>
          )}
          {(() => {
            const filteredGroupScripts = scriptFilter.trim()
              ? groupScripts.filter(
                  (s) =>
                    s.title.toLowerCase().includes(scriptFilter.toLowerCase()) ||
                    (s.description || '').toLowerCase().includes(scriptFilter.toLowerCase())
                )
              : groupScripts;

            if (groupScripts.length === 0) {
              return (
                <p style={{ color: 'var(--text-secondary)' }}>
                  No scripts available in this group. Upload scripts from the Scripts tab first.
                </p>
              );
            }
            if (filteredGroupScripts.length === 0) {
              return (
                <p style={{ color: 'var(--text-secondary)', padding: '0.5rem 0' }}>
                  No scripts match &ldquo;{scriptFilter}&rdquo;.
                </p>
              );
            }
            return (
              <fieldset style={{ border: 'none', padding: 0, margin: 0 }}>
                <legend style={{ fontWeight: 600, marginBottom: '0.75rem', fontSize: '0.9375rem' }}>
                  Select scripts to assign:
                </legend>
                {filteredGroupScripts.map((script) => (
                  <label
                    key={script.id}
                    style={{
                      display: 'flex', alignItems: 'flex-start', gap: '0.75rem',
                      padding: '0.625rem 0', cursor: 'pointer',
                      borderBottom: '1px solid var(--border-color)',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={selectedScriptIds.has(script.id)}
                      onChange={(e) => {
                        setSelectedScriptIds((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.add(script.id); else next.delete(script.id);
                          return next;
                        });
                      }}
                      style={{ marginTop: '2px', flexShrink: 0 }}
                    />
                    <div>
                      <div style={{ fontWeight: 500 }}>{script.title}</div>
                      {script.description && (
                        <div style={{ fontSize: '0.875rem', color: 'var(--text-secondary)' }}>
                          {script.description}
                        </div>
                      )}
                    </div>
                  </label>
                ))}
              </fieldset>
            );
          })()}
          <div className="modal__actions">
            <button
              className="btn-secondary"
              onClick={() => { setManageScriptsOpen(false); setScriptFilter(''); }}
              disabled={savingScripts}
            >
              Cancel
            </button>
            <button
              className="btn-primary"
              disabled={savingScripts || groupScripts.length === 0}
              onClick={async () => {
                try {
                  setSavingScripts(true);
                  await scriptsApi.setAnimalScripts(Number(groupId), Number(id), Array.from(selectedScriptIds));
                  const res = await animalsApi.getById(Number(groupId), Number(id));
                  setAnimal(res.data);
                  setManageScriptsOpen(false);
                  setScriptFilter('');
                  toast.showSuccess('Protocol scripts updated');
                } catch {
                  toast.showError('Failed to update scripts. Please try again.');
                } finally {
                  setSavingScripts(false);
                }
              }}
            >
              {savingScripts ? 'Saving…' : 'Save Changes'}
            </button>
          </div>
        </Modal>
        {showHistoryModal && (
          <CommentHistoryModal history={commentHistory} onClose={() => setShowHistoryModal(false)} />
        )}
      </div>
      <ConfirmDialog
        isOpen={confirmDialog.isOpen}
        title={confirmDialog.title}
        message={confirmDialog.message}
        variant="danger"
        confirmLabel="Delete"
        onConfirm={confirmDialog.onConfirm}
        onCancel={closeConfirmDialog}
      />
    </div>
  );
};

export default AnimalDetailPage;
