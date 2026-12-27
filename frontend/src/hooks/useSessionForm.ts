import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AnimalComment, CommentTag, SessionMetadata } from '../api/client';
import {
  latestSessionDraft, moveSessionDraft, newSessionDraftKey, readSessionDraft, removeUnownedSessionDrafts,
  sessionDraftPrefix, storeSessionDraft,
} from '../utils/sessionDraft';
import { readUnsentNote, storeUnsentNote, unsentNoteKey } from '../utils/unsentNote';
import type { UnsentNote } from '../utils/unsentNote';
import { useAuth } from './useAuth';

export type FormMode = 'quick' | 'structured';

export interface SessionFormOptions {
  // Not known yet when the form also asks for it. Drafts start once it is.
  animalId: number | undefined;
  availableTags: CommentTag[];
  onSubmit: (content: string, imageUrl: string, tagIds: number[], metadata?: SessionMetadata) => Promise<void>;
  editingComment?: AnimalComment | null;
  // What it opens as.
  initialMode?: FormMode;
  // What a new session starts with. Left as it is, it doesn't count as entered,
  // and the date follows this one when it changes with the animal.
  opening?: { date?: string; startTime?: string };
  // Keeps a session that wasn't sent as a draft: also when the form goes away
  // without a word, like on Back, when sending it fails, and when a quick note
  // is sent instead of it. There are no drafts before an animal is picked.
  // A quick note is only kept through keepQuickNote.
  keepUnsent?: boolean;
  // Whether there are photos to send along, which the form's user looks after.
  hasPhotos?: boolean;
}

export interface SessionFields {
  sessionGoal: string;
  sessionOutcome: string;
  behaviorNotes: string;
  medicalNotes: string;
  sessionRating: number;
  otherNotes: string;
  sessionDate: string;
  sessionStartTime: string;
  sessionEndTime: string;
}

export const FIELD_LIMITS = {
  session_goal: 200,
  session_outcome: 2000,
  behavior_notes: 1000,
  medical_notes: 1000,
  other_notes: 1000,
} as const;

const getTodayDate = (): string => {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
};

export const getCurrentTime = (): string => {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
};

// What is behind a form for a session report or a quick note, in both looks:
// its fields, its draft on this device, the tags it adds by itself, and sending
// it. A form that uses it needs a key with the person's public_id, so that
// nobody goes on with someone else's notes.
export function useSessionForm({
  animalId, availableTags, onSubmit, editingComment, initialMode = 'structured', opening, keepUnsent = false, hasPhotos = false,
}: SessionFormOptions) {
  const publicId = useAuth().user?.public_id;
  const isEditMode = !!editingComment;
  const startsAt = opening?.startTime ?? '';
  const [mode, setMode] = useState<FormMode>(initialMode);
  const [commentText, setCommentText] = useState('');
  const [commentImage, setCommentImage] = useState('');
  const [selectedTags, setSelectedTags] = useState<number[]>([]);
  
  // Structured session fields
  const [sessionGoal, setSessionGoal] = useState('');
  const [sessionOutcome, setSessionOutcome] = useState('');
  const [behaviorNotes, setBehaviorNotes] = useState('');
  const [medicalNotes, setMedicalNotes] = useState('');
  const [sessionRating, setSessionRating] = useState<number>(0);
  const [otherNotes, setOtherNotes] = useState('');
  const [sessionDate, setSessionDate] = useState<string>(() => opening?.date ?? getTodayDate());
  const [sessionStartTime, setSessionStartTime] = useState(startsAt);
  const [sessionEndTime, setSessionEndTime] = useState('');
  const [tab, setTab] = useState<'session' | 'escalations'>('session');
  const [draftSaved, setDraftSaved] = useState(false);
  // The key of an earlier draft for this animal that nobody restored or dismissed yet
  const [offeredDraft, setOfferedDraft] = useState<string | null>(null);
  // The session as the form was opened with, or as a draft was restored.
  const [unchanged, setUnchanged] = useState<SessionFields>(() => {
    const session = editingComment?.metadata;
    return {
      sessionGoal: session?.session_goal || '',
      sessionOutcome: session?.session_outcome || '',
      behaviorNotes: session?.behavior_notes || '',
      medicalNotes: session?.medical_notes || '',
      sessionRating: session?.session_rating || 0,
      otherNotes: session?.other_notes || '',
      sessionDate: session ? session.session_date || '' : sessionDate,
      sessionStartTime: session ? session.session_start_time || '' : startsAt,
      sessionEndTime: session?.session_end_time || '',
    };
  });
  
  // Track which tags were auto-applied vs manually selected
  const [autoAppliedTags, setAutoAppliedTags] = useState<number[]>([]);

  const customTags = useMemo(() => availableTags.filter(t => !t.is_system), [availableTags]);

  // Use refs to access current state in interval callback
  const stateRef = useRef({
    sessionGoal,
    sessionOutcome,
    behaviorNotes,
    medicalNotes,
    sessionRating,
    otherNotes,
    sessionDate,
    sessionStartTime,
    sessionEndTime,
  });

  // Update ref whenever state changes
  useEffect(() => {
    stateRef.current = {
      sessionGoal,
      sessionOutcome,
      behaviorNotes,
      medicalNotes,
      sessionRating,
      otherNotes,
      sessionDate,
      sessionStartTime,
      sessionEndTime,
    };
  }, [sessionGoal, sessionOutcome, behaviorNotes, medicalNotes, sessionRating, otherNotes, sessionDate, sessionStartTime, sessionEndTime]);

  // Draft management helper functions
  const draftPrefix = publicId && animalId !== undefined ? sessionDraftPrefix(publicId, animalId) : null;
  // The autosave below outlives a render, and the animal can change meanwhile.
  const draftPrefixRef = useRef(draftPrefix);
  useEffect(() => {
    draftPrefixRef.current = draftPrefix;
  }, [draftPrefix]);
  // The key of the draft that holds what is in this form, if there is one.
  const ownDraftRef = useRef<string | null>(null);

  // What is in the form moves along to another animal, and so does its draft.
  const moveOwnDraft = (prefix: string) => {
    const own = ownDraftRef.current;
    if (own && !own.startsWith(prefix)) ownDraftRef.current = moveSessionDraft(own, prefix);
  };

  const saveDraft = () => {
    const state = stateRef.current;
    const prefix = draftPrefixRef.current;
    if (!prefix) return;
    
    const draft = {
      sessionGoal: state.sessionGoal,
      sessionOutcome: state.sessionOutcome,
      behaviorNotes: state.behaviorNotes,
      medicalNotes: state.medicalNotes,
      sessionRating: state.sessionRating,
      otherNotes: state.otherNotes,
      sessionDate: state.sessionDate,
      sessionStartTime: state.sessionStartTime,
      sessionEndTime: state.sessionEndTime,
      savedAt: new Date().toISOString(),
    };
    
    // Only save if there's actual content. The time it opened with is none.
    const hasContent = state.sessionGoal || state.sessionOutcome || state.behaviorNotes || 
                       state.medicalNotes || state.sessionRating > 0 || state.otherNotes ||
                       state.sessionStartTime !== startsAt || state.sessionEndTime;
    if (hasContent) {
      moveOwnDraft(prefix);
      ownDraftRef.current ??= newSessionDraftKey(prefix);
      // No room to move it: keep the copy there is, not this animal's notes at the last one.
      if (!ownDraftRef.current.startsWith(prefix)) return;
      if (!storeSessionDraft(ownDraftRef.current, JSON.stringify(draft))) return;
      setDraftSaved(true);
      setTimeout(() => setDraftSaved(false), 2000); // Hide indicator after 2s
    }
  };

  const discardDraft = () => {
    if (!ownDraftRef.current) return;
    localStorage.removeItem(ownDraftRef.current);
    ownDraftRef.current = null;
  };

  // What was typed, saved and then erased must not come back.
  const isSessionEmpty = !(sessionGoal || sessionOutcome || behaviorNotes || medicalNotes || sessionRating > 0 ||
    otherNotes || sessionStartTime !== startsAt || sessionEndTime);
  useEffect(() => {
    if (isSessionEmpty) discardDraft();
  }, [isSessionEmpty]);

  const isSessionChanged =
    sessionGoal !== unchanged.sessionGoal ||
    sessionOutcome !== unchanged.sessionOutcome ||
    behaviorNotes !== unchanged.behaviorNotes ||
    medicalNotes !== unchanged.medicalNotes ||
    sessionRating !== unchanged.sessionRating ||
    otherNotes !== unchanged.otherNotes ||
    sessionDate !== unchanged.sessionDate ||
    sessionStartTime !== unchanged.sessionStartTime ||
    sessionEndTime !== unchanged.sessionEndTime;

  useEffect(removeUnownedSessionDrafts, []);

  // Offer the animal's existing draft (but skip in edit mode)
  useEffect(() => {
    if (isEditMode) return; // Don't restore drafts when editing
    
    if (draftPrefix) moveOwnDraft(draftPrefix);
    setOfferedDraft(draftPrefix && latestSessionDraft(draftPrefix, ownDraftRef.current));
  }, [isEditMode, draftPrefix]);

  // Pre-fill form when editingComment changes
  useEffect(() => {
    if (!editingComment) return;
    
    // Pre-fill tags
    setSelectedTags(editingComment.tags?.map(t => t.id) || []);
    
    // Pre-fill image
    setCommentImage(editingComment.image_url || '');
    
    // Check if this is a structured session report or a quick comment
    if (editingComment.metadata) {
      // Structured session report
      setMode('structured');
      setTab(editingComment.metadata.behavior_notes || editingComment.metadata.medical_notes ? 'escalations' : 'session');
      setSessionGoal(editingComment.metadata.session_goal || '');
      setSessionOutcome(editingComment.metadata.session_outcome || '');
      setBehaviorNotes(editingComment.metadata.behavior_notes || '');
      setMedicalNotes(editingComment.metadata.medical_notes || '');
      setSessionRating(editingComment.metadata.session_rating || 0);
      setOtherNotes(editingComment.metadata.other_notes || '');
      setSessionDate(editingComment.metadata.session_date || '');
      setSessionStartTime(editingComment.metadata.session_start_time || '');
      setSessionEndTime(editingComment.metadata.session_end_time || '');
      setCommentText('');
    } else {
      // Quick comment
      setMode('quick');
      setCommentText(editingComment.content || '');
      setSessionGoal('');
      setSessionOutcome('');
      setBehaviorNotes('');
      setMedicalNotes('');
      setSessionRating(0);
      setOtherNotes('');
    }
  }, [editingComment]);

  // Auto-save draft every 30 seconds - using callback to access current state (skip in edit mode)
  useEffect(() => {
    if (mode !== 'structured' || isEditMode) return;
    
    const interval = setInterval(() => {
      saveDraft();
    }, 30000); // 30 seconds
    
    return () => clearInterval(interval);
  }, [mode, isEditMode]); // Only depend on mode and isEditMode, saveDraft uses ref for current values

  const handleRestoreDraft = () => {
    setOfferedDraft(null);
    // As it is now: another tab may have written more, or posted it.
    const draft = offeredDraft && readSessionDraft(offeredDraft);
    if (draft) {
      const restored: SessionFields = {
        sessionGoal: draft.sessionGoal || '',
        sessionOutcome: draft.sessionOutcome || '',
        behaviorNotes: draft.behaviorNotes || '',
        medicalNotes: draft.medicalNotes || '',
        sessionRating: draft.sessionRating || 0,
        otherNotes: draft.otherNotes || '',
        sessionDate: draft.sessionDate || getTodayDate(),
        sessionStartTime: draft.sessionStartTime || '',
        sessionEndTime: draft.sessionEndTime || '',
      };
      isOpeningDate.current = false;
      setMode('structured');
      setSessionGoal(restored.sessionGoal);
      setSessionOutcome(restored.sessionOutcome);
      setBehaviorNotes(restored.behaviorNotes);
      setMedicalNotes(restored.medicalNotes);
      setSessionRating(restored.sessionRating);
      setOtherNotes(restored.otherNotes);
      setSessionDate(restored.sessionDate);
      setSessionStartTime(restored.sessionStartTime);
      setSessionEndTime(restored.sessionEndTime);
      setUnchanged(restored);
      discardDraft();
      ownDraftRef.current = offeredDraft;
    }
  };

  const handleDismissDraft = () => {
    if (offeredDraft) localStorage.removeItem(offeredDraft);
    setOfferedDraft(null);
  };

  // Nobody has chosen the date yet.
  const isOpeningDate = useRef(!editingComment);
  const openingDate = opening?.date;
  useEffect(() => {
    if (!openingDate || !isOpeningDate.current) return;
    setSessionDate(openingDate);
    setUnchanged((before) => (before.sessionDate === openingDate ? before : { ...before, sessionDate: openingDate }));
  }, [openingDate]);
  const chooseSessionDate = (date: string) => {
    isOpeningDate.current = false;
    setSessionDate(date);
  };

  // What to do with the session when the form goes away.
  const sessionState = useRef<'unsent' | 'sending' | 'discarded'>('unsent');
  const isOpen = useRef(true);
  const hasUnsentRef = useRef(false);
  useEffect(() => {
    hasUnsentRef.current = keepUnsent && !isEditMode && isSessionChanged;
  });
  const saveUnsent = () => {
    if (hasUnsentRef.current && sessionState.current === 'unsent') saveDraft();
  };
  useEffect(() => {
    isOpen.current = true;
    // Closing the tab unmounts nothing, and a phone can end one in the
    // background without a word.
    const onHidden = () => {
      if (document.visibilityState === 'hidden') saveUnsent();
    };
    window.addEventListener('pagehide', saveUnsent);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      isOpen.current = false;
      window.removeEventListener('pagehide', saveUnsent);
      document.removeEventListener('visibilitychange', onHidden);
      saveUnsent();
    };
    // Only on leaving. It goes by refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const discard = () => {
    sessionState.current = 'discarded';
    discardDraft();
    forgetQuickNote();
  };

  // The text of a quick note that couldn't be sent comes back by itself.
  const quickNoteKey = keepUnsent && !isEditMode && publicId && animalId !== undefined ? unsentNoteKey(publicId, animalId) : null;
  // Where the text in this form is kept, if it is.
  const ownQuickNote = useRef<string | null>(null);
  // The text as it came back, until they change it.
  const broughtBack = useRef<string | null>(null);
  // An earlier note that is kept in the same place, and isn't in this form.
  const otherQuickNote = useRef<UnsentNote | null>(null);
  const forgetQuickNote = () => {
    if (ownQuickNote.current) {
      if (otherQuickNote.current) storeUnsentNote(ownQuickNote.current, otherQuickNote.current);
      else localStorage.removeItem(ownQuickNote.current);
    }
    ownQuickNote.current = null;
    otherQuickNote.current = null;
    broughtBack.current = null;
  };
  // Before it is painted, so that the field isn't empty at first.
  useLayoutEffect(() => {
    if (!quickNoteKey) return;
    // What nobody typed here is about the other animal, and stays kept for it.
    const isOthers = ownQuickNote.current !== null && ownQuickNote.current !== quickNoteKey && commentText === broughtBack.current;
    if (commentText && !isOthers) return;
    const kept = mode === 'quick' ? readUnsentNote(quickNoteKey) : null;
    if (!kept && !isOthers) return;
    ownQuickNote.current = kept && quickNoteKey;
    otherQuickNote.current = null;
    broughtBack.current = kept && kept.text;
    setCommentText(kept?.text ?? '');
    // Not again when they erase it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, quickNoteKey]);
  const changeCommentText = (text: string) => {
    if (!text) forgetQuickNote();
    setCommentText(text);
  };
  const keepQuickNote = (animalName: string, told: boolean) => {
    if (mode !== 'quick' || !quickNoteKey || !commentText.trim()) return;
    if (ownQuickNote.current !== quickNoteKey) forgetQuickNote(); // it was for another animal
    if (!ownQuickNote.current) otherQuickNote.current = readUnsentNote(quickNoteKey);
    const other = otherQuickNote.current;
    ownQuickNote.current = quickNoteKey;
    storeUnsentNote(quickNoteKey, { text: other ? `${other.text}\n\n${commentText}` : commentText, animalName, told, keptAt: Date.now() });
  };

  // Auto-tag logic
  useEffect(() => {
    const behaviorTag = findTagByType(availableTags, 'behavior');
    const medicalTag = findTagByType(availableTags, 'medical');
    
    const newTags = [...selectedTags];
    const newAutoAppliedTags = [...autoAppliedTags];
    
    // Auto-select behavior tag if behavior notes have content
    if (behaviorNotes.trim() && behaviorTag && !newTags.includes(behaviorTag.id)) {
      newTags.push(behaviorTag.id);
      newAutoAppliedTags.push(behaviorTag.id);
    } else if (!behaviorNotes.trim() && behaviorTag && newTags.includes(behaviorTag.id)) {
      // Only remove behavior tag if it was auto-applied (not manually selected)
      if (autoAppliedTags.includes(behaviorTag.id)) {
        const index = newTags.indexOf(behaviorTag.id);
        if (index > -1) {
          newTags.splice(index, 1);
        }
        const autoIndex = newAutoAppliedTags.indexOf(behaviorTag.id);
        if (autoIndex > -1) {
          newAutoAppliedTags.splice(autoIndex, 1);
        }
      }
    }
    
    // Auto-select medical tag if medical notes have content
    if (medicalNotes.trim() && medicalTag && !newTags.includes(medicalTag.id)) {
      newTags.push(medicalTag.id);
      newAutoAppliedTags.push(medicalTag.id);
    } else if (!medicalNotes.trim() && medicalTag && newTags.includes(medicalTag.id)) {
      // Only remove medical tag if it was auto-applied (not manually selected)
      if (autoAppliedTags.includes(medicalTag.id)) {
        const index = newTags.indexOf(medicalTag.id);
        if (index > -1) {
          newTags.splice(index, 1);
        }
        const autoIndex = newAutoAppliedTags.indexOf(medicalTag.id);
        if (autoIndex > -1) {
          newAutoAppliedTags.splice(autoIndex, 1);
        }
      }
    }
    
    if (newTags.length !== selectedTags.length || !newTags.every((id, i) => id === selectedTags[i])) {
      setSelectedTags(newTags);
    }
    if (newAutoAppliedTags.length !== autoAppliedTags.length || !newAutoAppliedTags.every((id, i) => id === autoAppliedTags[i])) {
      setAutoAppliedTags(newAutoAppliedTags);
    }
  }, [behaviorNotes, medicalNotes, availableTags]);

  // Drop any selected tag IDs that no longer exist in availableTags
  useEffect(() => {
    const validIds = new Set(availableTags.map(t => t.id));
    setSelectedTags(prev => prev.filter(id => validIds.has(id)));
  }, [availableTags]);

  const findTagByType = (tags: CommentTag[], type: 'behavior' | 'medical'): CommentTag | null => {
    // 1. First, try exact name match (case-insensitive)
    const byName = tags.find(t => t.name.toLowerCase() === type.toLowerCase());
    if (byName) return byName;
    
    // 2. Fallback: look for system tags with matching names
    const systemTag = tags.find(t => t.is_system && t.name.toLowerCase().includes(type));
    if (systemTag) return systemTag;
    
    // 3. No matching tag found
    return null;
  };

  const handleModeToggle = () => {
    setMode(mode === 'quick' ? 'structured' : 'quick');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    let content = '';
    let metadata: SessionMetadata | undefined;
    
    if (mode === 'quick') {
      content = commentText.trim();
    } else {
      // Build structured content from all fields
      const parts: string[] = [];
      
      if (sessionGoal.trim()) {
        parts.push(`**Session Goal:** ${sessionGoal.trim()}`);
      }
      if (sessionOutcome.trim()) {
        parts.push(`**Session Outcome:** ${sessionOutcome.trim()}`);
      }
      if (behaviorNotes.trim()) {
        parts.push(`**Behavior:** ${behaviorNotes.trim()}`);
      }
      if (medicalNotes.trim()) {
        parts.push(`**Medical:** ${medicalNotes.trim()}`);
      }
      if (otherNotes.trim()) {
        parts.push(`**Other Notes:** ${otherNotes.trim()}`);
      }
      
      content = parts.join('\n\n');
      
      // Only include metadata if at least one field has content
      if (sessionGoal || sessionOutcome || behaviorNotes || medicalNotes || sessionRating > 0 || otherNotes || sessionStartTime || sessionEndTime) {
        metadata = {
          session_goal: sessionGoal.trim() || undefined,
          session_outcome: sessionOutcome.trim() || undefined,
          behavior_notes: behaviorNotes.trim() || undefined,
          medical_notes: medicalNotes.trim() || undefined,
          session_rating: sessionRating > 0 ? sessionRating : undefined,
          other_notes: otherNotes.trim() || undefined,
          session_date: sessionDate || undefined,
          session_start_time: sessionStartTime || undefined,
          session_end_time: sessionEndTime || undefined,
        };
      }
    }
    
    if (!content && !commentImage && !hasPhotos) {
      return; // Nothing to submit
    }
    
    // The tags for escalations go with a session, not with a quick note sent instead of it.
    const tagIds = mode === 'quick' && keepUnsent ? manuallySelectedTags : selectedTags;
    if (mode === 'structured') sessionState.current = 'sending';
    try {
      await onSubmit(content, commentImage, tagIds, metadata);
    } catch (error) {
      sessionState.current = 'unsent';
      saveUnsent(); // if the login has expired, the page goes next
      throw error;
    }
    if (mode === 'quick' && keepUnsent) {
      forgetQuickNote();
      return; // the session is kept on closing
    }
    
    // Clear draft on successful submission (but only if not editing)
    if (!isEditMode) {
      discardDraft();
    }
    
    // Reset form (but only if not editing - parent will handle state cleanup)
    if (!isEditMode) {
      setCommentText('');
      setCommentImage('');
      setSelectedTags([]);
      setSessionGoal('');
      setSessionOutcome('');
      setBehaviorNotes('');
      setMedicalNotes('');
      setSessionRating(0);
      setOtherNotes('');
      setSessionDate(getTodayDate());
      setSessionStartTime('');
      setSessionEndTime('');
      setTab('session');
    }
  };

  const isFormValid = (): boolean => {
    if (mode === 'quick') {
      return commentText.trim().length > 0 || commentImage.length > 0;
    } else {
      // At least one field should have content for structured mode
      return sessionGoal.trim().length > 0 ||
        sessionOutcome.trim().length > 0 ||
        behaviorNotes.trim().length > 0 ||
        medicalNotes.trim().length > 0 ||
        otherNotes.trim().length > 0 ||
        sessionRating > 0 ||
        commentImage.length > 0;
    }
  };

  const manuallySelectedTags = useMemo(
    () => selectedTags.filter(id => !autoAppliedTags.includes(id)),
    [selectedTags, autoAppliedTags],
  );

  const isDirty = () => {
    const textBefore = editingComment && !editingComment.metadata ? editingComment.content || '' : '';
    const same =
      commentText === textBefore &&
      commentImage === (editingComment?.image_url || '') &&
      !isSessionChanged;
    // The form itself drops tags that no longer exist, and adds some.
    const tagsBefore = (editingComment?.tags ?? []).map(t => t.id).filter(id => availableTags.some(t => t.id === id));
    const tagsNow = selectedTags.filter(id => tagsBefore.includes(id) || !autoAppliedTags.includes(id));
    return !same || tagsNow.length !== tagsBefore.length || tagsNow.some(id => !tagsBefore.includes(id));
  };

  return {
    isEditMode, mode, setMode, handleModeToggle, tab, setTab,
    commentText, setCommentText: changeCommentText, keepQuickNote, commentImage, setCommentImage,
    sessionGoal, setSessionGoal, sessionOutcome, setSessionOutcome,
    behaviorNotes, setBehaviorNotes, medicalNotes, setMedicalNotes,
    sessionRating, setSessionRating, otherNotes, setOtherNotes,
    sessionDate, setSessionDate: chooseSessionDate, sessionStartTime, setSessionStartTime, sessionEndTime, setSessionEndTime,
    customTags, selectedTags, setSelectedTags, manuallySelectedTags, findTagByType,
    draftSaved, offeredDraft, handleRestoreDraft, handleDismissDraft, discard,
    handleSubmit, isFormValid, isDirty,
  };
}
