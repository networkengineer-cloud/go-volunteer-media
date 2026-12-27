import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import axios from 'axios';
import { useParams } from 'react-router-dom';
import { animalsApi, groupsApi, updatesApi } from '../../../api/client';
import { ShellHeaderContext } from '../../../contexts/ShellHeaderContext';
import { useAuth } from '../../../hooks/useAuth';
import { useToast } from '../../../hooks/useToast';
import { groupViewPath } from '../../../utils/groupView';
import { CameraIcon } from '../icons';
import { useGoBack } from '../useGoBack';
import { useLoad } from '../useLoad';
import { EMPTY_DRAFT, isEmpty, readDraft, storeDraft } from './draft';
import type { AnnouncementDraft } from './draft';
import '../controls.css';
import './Announcements.css';

// The API's limits.
const MAX_TITLE = 200;
const MIN_TITLE = 2;
const MIN_MESSAGE = 10;
const MAX_PHOTO_MB = 10;

const problemOf = (error: unknown, otherwise: string): string =>
  (axios.isAxiosError(error) && error.response?.data?.error) || otherwise;

interface SwitchProps {
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}

const Switch: React.FC<SwitchProps> = ({ label, hint, checked, disabled, onChange }) => (
  <label className="nl-switch">
    <span className="nl-switch__text">
      <strong>{label}</strong>
      <span className="nl-field__hint">{hint}</span>
    </span>
    <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
  </label>
);

const AnnouncementForm: React.FC<{ groupId: number; publicId: string }> = ({ groupId, publicId }) => {
  const toast = useToast();
  const goBack = useGoBack();
  const { actionSlot } = useContext(ShellHeaderContext);

  const { data: group } = useLoad(useCallback(async () => (await groupsApi.getById(groupId)).data, [groupId]), 0);
  const [draft, setDraft] = useState(() => readDraft(publicId, groupId));
  const [isRestored, setIsRestored] = useState(() => !isEmpty(draft));
  const [problem, setProblem] = useState<{ field: 'title' | 'message'; text: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [posting, setPosting] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const photoRef = useRef<HTMLInputElement>(null);
  const isOpen = useRef(true);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  const change = (changes: Partial<AnnouncementDraft>) => {
    const next = { ...draft, ...changes };
    setDraft(next);
    setProblem(null);
    storeDraft(publicId, groupId, next);
  };

  const addPhoto = async (file: File | undefined) => {
    if (photoRef.current) photoRef.current.value = ''; // so the same one can be picked again
    if (!file) return;
    if (file.size > MAX_PHOTO_MB * 1024 * 1024) {
      toast.showError(`That photo is too big. It can be ${MAX_PHOTO_MB} MB at most.`);
      return;
    }
    setUploading(true);
    try {
      // The upload for groups is for site admins only.
      const { data } = await animalsApi.uploadImage(file);
      // They may have typed on meanwhile.
      if (isOpen.current) {
        setDraft((now) => {
          const next = { ...now, imageUrl: data.url };
          storeDraft(publicId, groupId, next);
          return next;
        });
      }
    } catch (error) {
      console.error('Failed to upload the photo:', error);
      toast.showError(problemOf(error, "Couldn't add the photo. Please try again."));
    } finally {
      setUploading(false);
    }
  };

  const post = async (event: React.FormEvent) => {
    event.preventDefault();
    if (posting || uploading) return;
    const title = draft.title.trim();
    const message = draft.message.trim();
    if (title.length < MIN_TITLE) {
      setProblem({ field: 'title', text: 'Add a title.' });
      titleRef.current?.focus();
      return;
    }
    if (message.length < MIN_MESSAGE) {
      setProblem({ field: 'message', text: `Write a message of at least ${MIN_MESSAGE} characters.` });
      messageRef.current?.focus();
      return;
    }
    setPosting(true);
    // Not kept while it is on its way, or coming back here could post it twice.
    storeDraft(publicId, groupId, EMPTY_DRAFT);
    try {
      const sendGroupMe = draft.groupMe && Boolean(group?.groupme_enabled);
      await updatesApi.create(groupId, title, message, draft.email, sendGroupMe, draft.imageUrl || undefined);
      toast.showSuccess('Announcement posted');
      if (isOpen.current) goBack(groupViewPath(groupId, 'activity'));
    } catch (error) {
      console.error('Failed to post the announcement:', error);
      storeDraft(publicId, groupId, draft);
      toast.showError(problemOf(error, "Couldn't post the announcement. Please try again."));
      setPosting(false);
    }
  };

  const errorText = (field: 'title' | 'message') =>
    problem?.field === field && <span id={`announcement-${field}-problem`} className="nl-announcement__problem" role="alert">{problem.text}</span>;
  const errorProps = (field: 'title' | 'message') =>
    problem?.field === field ? { 'aria-invalid': true, 'aria-describedby': `announcement-${field}-problem` } : {};

  return (
    <form className="nl-page nl-announcement nl-fields" onSubmit={post} noValidate>
      {actionSlot && createPortal(<span className="nl-announcement__who">Group admins</span>, actionSlot)}
      <h1 className="nl-announcement__heading">New announcement</h1>

      {isRestored && (
        <div className="nl-announcement__restored">
          <span role="status">This is what you wrote earlier.</span>
          <button
            type="button"
            className="nl-text-button"
            disabled={posting}
            onClick={() => {
              change(EMPTY_DRAFT);
              setIsRestored(false);
              titleRef.current?.focus();
            }}
          >
            Start over
          </button>
        </div>
      )}

      <label className="nl-field">
        <span className="nl-field__label">Title</span>
        <input
          ref={titleRef}
          type="text"
          className="nl-field__input"
          maxLength={MAX_TITLE}
          value={draft.title}
          disabled={posting}
          onChange={(e) => change({ title: e.target.value })}
          {...errorProps('title')}
        />
        {errorText('title')}
      </label>
      <label className="nl-field">
        <span className="nl-field__label">Message</span>
        <textarea
          ref={messageRef}
          className="nl-field__input"
          rows={6}
          value={draft.message}
          disabled={posting}
          onChange={(e) => change({ message: e.target.value })}
          {...errorProps('message')}
        />
        {errorText('message')}
      </label>

      <input
        ref={photoRef}
        type="file"
        accept="image/*"
        hidden
        aria-label="Photo"
        onChange={(e) => addPhoto(e.target.files?.[0])}
      />
      {draft.imageUrl ? (
        <div className="nl-field">
          <img className="nl-announcement__image" src={draft.imageUrl} alt="Your photo" />
          <button type="button" className="nl-text-button" disabled={posting} onClick={() => change({ imageUrl: '' })}>
            Remove photo
          </button>
        </div>
      ) : (
        <button type="button" className="nl-button nl-announcement__photo" disabled={posting || uploading} onClick={() => photoRef.current?.click()}>
          <CameraIcon />
          {uploading ? 'Adding photo…' : 'Add photo'}
        </button>
      )}

      <fieldset className="nl-field">
        <legend className="nl-card__label">Also send it</legend>
        <Switch
          label="Email"
          hint="To members with emails turned on"
          checked={draft.email}
          disabled={posting}
          onChange={(email) => change({ email })}
        />
        {group?.groupme_enabled && (
          <Switch
            label="GroupMe"
            hint="Posts to the group chat"
            checked={draft.groupMe}
            disabled={posting}
            onChange={(groupMe) => change({ groupMe })}
          />
        )}
      </fieldset>

      <div className="nl-announcement__footer">
        <button type="submit" className="nl-button nl-button--main" disabled={posting || uploading}>
          {posting ? 'Posting…' : `Post to ${group?.name ?? 'the group'}`}
        </button>
        <span className="nl-field__hint">
          Shows in everyone's home feed.{draft.email && " Emails can't be unsent."}
        </span>
      </div>
    </form>
  );
};

// Writes an announcement. The route lets only group admins in. Another group or
// person has a draft of their own.
const NewAnnouncementPage: React.FC = () => {
  const { groupId } = useParams();
  const publicId = useAuth().user?.public_id ?? '';
  return <AnnouncementForm key={`${publicId}/${groupId}`} groupId={Number(groupId)} publicId={publicId} />;
};

export default NewAnnouncementPage;
