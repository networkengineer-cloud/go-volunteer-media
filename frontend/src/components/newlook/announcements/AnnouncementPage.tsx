import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { groupsApi, updatesApi } from '../../../api/client';
import { useAuth } from '../../../hooks/useAuth';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { useToast } from '../../../hooks/useToast';
import { formatDisplayName } from '../../../utils/formatName';
import { groupViewPath } from '../../../utils/groupView';
import { isPreviewingAsMember } from '../../../utils/previewRole';
import SkeletonLoader from '../../SkeletonLoader';
import BottomSheet from '../BottomSheet';
import { AnnouncementIcon } from '../icons';
import { dayWritten } from '../noteTime';
import { orNull } from '../orNull';
import { useGoBack } from '../useGoBack';
import { useLoad } from '../useLoad';
import '../controls.css';
import './Announcements.css';

// The page around it, with the way back that phones have in the header above.
const Frame: React.FC<{ groupId: number; busy?: boolean; children: React.ReactNode }> = ({ groupId, busy, children }) => {
  const goBack = useGoBack();
  return (
    <div className="nl-page nl-announcement nl-announcement--open" aria-busy={busy}>
      <button type="button" className="nl-text-button nl-announcement__back" onClick={() => goBack(groupViewPath(groupId, 'activity'))}>
        <span aria-hidden="true">‹&nbsp;</span>Home
      </button>
      {children}
    </div>
  );
};

// One announcement, whole.
const Announcement: React.FC<{ groupId: number; id: number }> = ({ groupId, id }) => {
  const { isAdmin } = useAuth();
  const timeZone = useShelterTimeZone();
  const toast = useToast();
  const goBack = useGoBack();
  const [attempt, setAttempt] = useState(0);
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const isOpen = useRef(true);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  const fetch = useCallback(
    async (signal: AbortSignal) => {
      const [{ data: announcement }, group, membership] = await Promise.all([
        updatesApi.getById(groupId, id, { signal }),
        orNull(groupsApi.getById(groupId)),
        orNull(groupsApi.getMembership(groupId)),
      ]);
      return { announcement, group, membership };
    },
    [groupId, id],
  );
  const { data, failed } = useLoad(fetch, attempt);

  if (failed) {
    return (
      <Frame groupId={groupId}>
        <div className="nl-card nl-announcement__message" role="alert">
          <p>Couldn't load this announcement. It may have been deleted.</p>
          <button type="button" className="nl-button" onClick={() => setAttempt(attempt + 1)}>Try again</button>
        </div>
      </Frame>
    );
  }
  if (!data) {
    return (
      <Frame groupId={groupId} busy>
        <SkeletonLoader variant="comment" count={2} />
      </Frame>
    );
  }

  const { announcement, group, membership } = data;
  const sent = [announcement.send_email && 'by email', announcement.send_groupme && "to the group's GroupMe"].filter(Boolean);

  const canDelete = (isAdmin || membership?.is_group_admin) && !(isAdmin && isPreviewingAsMember(groupId));

  const remove = async () => {
    setDeleting(true);
    try {
      await updatesApi.delete(groupId, id);
      toast.showSuccess('Announcement deleted');
      if (isOpen.current) goBack(groupViewPath(groupId, 'activity'));
    } catch (error) {
      console.error('Failed to delete the announcement:', error);
      toast.showError("Couldn't delete the announcement. Please try again.");
      setAsking(false);
      setDeleting(false);
    }
  };

  return (
    <Frame groupId={groupId}>
      <article className="nl-card nl-announcement__card">
        <div className="nl-announcement__from">
          <span className="nl-announcement__icon"><AnnouncementIcon /></span>
          <span>
            <strong className="nl-announcement__author">
              {announcement.user ? formatDisplayName(announcement.user) : 'Unknown'}
            </strong>
            <span className="nl-card__meta">
              {[dayWritten(announcement.created_at, timeZone), group?.name].filter(Boolean).join(' · ')}
            </span>
          </span>
        </div>
        <h1 className="nl-announcement__title">{announcement.title}</h1>
        <p className="nl-announcement__text">{announcement.content}</p>
        {announcement.image_url && <img className="nl-announcement__image" src={announcement.image_url} alt="" />}
        {(sent.length > 0 || canDelete) && (
          <div className="nl-announcement__end">
            {sent.length > 0 && <span className="nl-card__meta">Also sent {sent.join(' and ')}.</span>}
            {canDelete && (
              // Not disabled, or it couldn't get the focus back from the sheet.
              <button
                type="button"
                className="nl-text-button nl-text-button--danger"
                aria-disabled={deleting}
                onClick={() => !deleting && setAsking(true)}
              >
                {deleting ? 'Deleting…' : 'Delete announcement'}
              </button>
            )}
          </div>
        )}
      </article>
      <BottomSheet
        isOpen={asking}
        onClose={() => setAsking(false)}
        title="Delete announcement"
        footer={
          <div className="nl-confirm__buttons">
            <button type="button" className="nl-button" onClick={() => setAsking(false)}>Keep it</button>
            <button type="button" className="nl-button nl-button--danger" disabled={deleting} onClick={remove}>
              {deleting ? 'Deleting…' : 'Delete'}
            </button>
          </div>
        }
      >
        <p>Delete this announcement for everyone?</p>
      </BottomSheet>
    </Frame>
  );
};

// Another announcement starts afresh.
const AnnouncementPage: React.FC = () => {
  const { groupId, id } = useParams();
  return <Announcement key={`${groupId}/${id}`} groupId={Number(groupId)} id={Number(id)} />;
};

export default AnnouncementPage;
