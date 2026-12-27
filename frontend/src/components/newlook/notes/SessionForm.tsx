import React, { useEffect, useId, useImperativeHandle, useRef, useState } from 'react';
import { FIELD_LIMITS, useSessionForm } from '../../../hooks/useSessionForm';
import type { FormMode, SessionFormOptions } from '../../../hooks/useSessionForm';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { addDays, timeInZone, todayInZone } from '../../../utils/shelterTime';
import { length, minutesBetween, shiftTime, shortDate } from '../noteTime';
import { RATINGS } from '../ratings';
import './SessionForm.css';

export interface SessionFormHandle {
  // Whether closing it now would lose something.
  isDirty: () => boolean;
  // Forgets what is in the form, also its draft, but not one that is only offered.
  discard: () => void;
  toggleMode: () => void;
}

interface SessionFormProps extends Omit<SessionFormOptions, 'keepUnsent'> {
  // For the Save button, which is outside the form.
  id: string;
  submitting: boolean;
  // Says or asks which animal it is.
  animalField: React.ReactNode;
  // Why it can't be sent yet, if the animal is the reason.
  animalError?: string;
  // An animal in quarantine takes sessions up to the day that began.
  quarantined?: { name: string; since: string };
  // Under the start time, while that is the one it opened with.
  startHint?: string;
  photoField?: React.ReactNode;
  // Runs before the note is sent. What is typed still counts as unsent then.
  beforeSubmit?: () => Promise<void>;
  // When it couldn't be sent. `keepText` keeps a quick note on this device.
  onFailed?: (keepText: (animalName: string, told: boolean) => void) => void;
  // Tells the sheet what to put in its heading.
  onShown: (mode: FormMode, date: string) => void;
  ref: React.Ref<SessionFormHandle>;
}

const LENGTHS = [[30, '30 min'], [45, '45 min'], [60, '1 hr']] as const;
const LONG_SESSION = 4 * 60;

interface TextFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  limit?: number;
  rows?: number;
  placeholder?: string;
  hint?: string;
  disabled: boolean;
}

const TextField: React.FC<TextFieldProps> = ({ label, value, onChange, limit, rows, placeholder, hint, disabled }) => {
  const id = useId();
  const Field = rows ? 'textarea' : 'input';
  const nearLimit = limit !== undefined && value.length > limit * 0.8;
  return (
    <div className="nl-field">
      <label htmlFor={id} className="nl-field__label">{label}</label>
      <Field
        id={id}
        className="nl-field__input"
        value={value}
        rows={rows}
        maxLength={limit}
        placeholder={placeholder}
        disabled={disabled}
        aria-describedby={hint || nearLimit ? `${id}-hint` : undefined}
        onChange={(e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(e.target.value)}
      />
      {(hint || nearLimit) && (
        <p id={`${id}-hint`} className="nl-field__hint">
          {nearLimit ? `${value.length} of ${limit} characters` : hint}
        </p>
      )}
    </div>
  );
};

// The new look's form for a session or a quick note. Today's SessionReportForm
// shares its logic, in useSessionForm.
const SessionForm: React.FC<SessionFormProps> = ({
  id, submitting, animalField, animalError, quarantined, startHint, photoField, beforeSubmit, onFailed, onShown, ref, ...options
}) => {
  const form = useSessionForm({ ...options, keepUnsent: true });
  const { mode, sessionDate, sessionStartTime: start, sessionEndTime: end, isEditMode } = form;
  const timeZone = useShelterTimeZone();
  const today = todayInZone(timeZone);
  const yesterday = addDays(today, -1);
  const thisYear = today.slice(0, 4);
  const [otherDay, setOtherDay] = useState(false);
  // A new object on every try to save, so that the message comes into view again.
  const [reported, setProblem] = useState<{ error?: 'animal' | 'date' | 'empty' }>({});
  const { error } = reported;
  const problemRef = useRef<HTMLParagraphElement>(null);
  const dateRef = useRef<HTMLInputElement & HTMLSelectElement>(null);
  const fieldId = useId();

  useImperativeHandle(ref, () => ({
    isDirty: form.isDirty,
    discard: form.discard,
    toggleMode: form.handleModeToggle,
  }));
  useEffect(() => onShown(mode, sessionDate), [onShown, mode, sessionDate]);

  const hasText = mode === 'quick'
    ? form.commentText.trim() !== ''
    : [form.sessionGoal, form.sessionOutcome, form.otherNotes, form.behaviorNotes, form.medicalNotes].some((t) => t.trim());
  // Photos alone are a quick note: nobody could tell what the session was.
  const canSend = hasText || (mode === 'quick' && options.hasPhotos);

  // Save is always in view, but the message may not be.
  useEffect(() => {
    problemRef.current?.scrollIntoView({ block: 'nearest' });
    if (reported.error !== 'date') return;
    dateRef.current?.scrollIntoView({ block: 'nearest' }); // right above the message
    dateRef.current?.focus({ preventScroll: true });
  }, [reported]);

  const isTooLate = mode === 'structured' && quarantined !== undefined && (!sessionDate || sessionDate > quarantined.since);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (animalError || isTooLate) form.setTab('session');
    if (animalError || isTooLate || !canSend) {
      setProblem({ error: animalError ? 'animal' : isTooLate ? 'date' : 'empty' });
      return;
    }
    setProblem({});
    // The sheet has told what went wrong; the form keeps what was typed.
    (beforeSubmit ? beforeSubmit().then(() => form.handleSubmit(e)) : form.handleSubmit(e)).catch(() => onFailed?.(form.keepQuickNote));
  };

  let problem: string | undefined;
  if (error === 'animal') problem = animalError;
  else if (error === 'empty' && !canSend) {
    problem = mode === 'quick' ? 'Write a note first.' : 'Write a goal, how it went or a note first.';
    if (mode !== 'quick' && options.hasPhotos) problem += ' For just photos, send a quick note instead.';
  }

  const setLength = (minutes: number) => {
    if (start) {
      form.setSessionEndTime(shiftTime(start, minutes));
    } else {
      const until = end || timeInZone(timeZone);
      form.setSessionEndTime(until);
      form.setSessionStartTime(shiftTime(until, -minutes));
    }
  };
  const minutes = start && end ? minutesBetween(start, end) : undefined;
  const showDateInput = otherDay || (sessionDate !== today && sessionDate !== yesterday);

  const dateField = {
    ref: dateRef,
    id: `${fieldId}-date`,
    'aria-invalid': (error === 'date' && isTooLate) || undefined,
    'aria-describedby': quarantined && `${fieldId}-quarantine`,
  };

  const session = (
    <>
      <div className={`nl-when ${showDateInput ? 'nl-when--other-day' : ''}`}>
        <div className="nl-field nl-when__date">
          <label htmlFor={`${fieldId}-date`} className="nl-field__label">Date</label>
          {showDateInput ? (
            <input
              {...dateField}
              className="nl-field__input"
              type="date"
              max={quarantined?.since ?? today}
              value={sessionDate}
              disabled={submitting}
              autoFocus={otherDay}
              onChange={(e) => form.setSessionDate(e.target.value)}
            />
          ) : (
            <select
              {...dateField}
              className="nl-field__input"
              value={sessionDate}
              disabled={submitting}
              onChange={(e) => (e.target.value ? form.setSessionDate(e.target.value) : setOtherDay(true))}
            >
              <option value={today}>Today</option>
              <option value={yesterday}>Yesterday</option>
              <option value="">Another day…</option>
            </select>
          )}
        </div>
        <div className="nl-field">
          <label htmlFor={`${fieldId}-start`} className="nl-field__label">Start</label>
          <input
            id={`${fieldId}-start`}
            className="nl-field__input"
            type="time"
            value={start}
            disabled={submitting}
            onChange={(e) => form.setSessionStartTime(e.target.value)}
          />
          {startHint && start === options.opening?.startTime && <p className="nl-field__hint">{startHint}</p>}
        </div>
        <div className="nl-field">
          <label htmlFor={`${fieldId}-end`} className="nl-field__label">End</label>
          <input
            id={`${fieldId}-end`}
            className="nl-field__input"
            type="time"
            value={end}
            disabled={submitting}
            onChange={(e) => form.setSessionEndTime(e.target.value)}
          />
        </div>
      </div>

      {error === 'date' && isTooLate ? (
        <p ref={problemRef} id={`${fieldId}-quarantine`} className="nl-note-form__problem" role="alert">
          {quarantined.name} has been in bite quarantine since {shortDate(quarantined.since, thisYear)}. Pick a date up to that day, or
          write a quick note instead.
        </p>
      ) : quarantined && (
        <p id={`${fieldId}-quarantine`} className="nl-field__hint">
          {quarantined.name} has been in bite quarantine since {shortDate(quarantined.since, thisYear)}. Log sessions up to that day here.
        </p>
      )}

      <div className="nl-length" role="group" aria-label="Length">
        <span className="nl-field__hint" aria-hidden="true">Length</span>
        {LENGTHS.map(([value, label]) => (
          <button
            key={value}
            type="button"
            className="nl-chip"
            aria-pressed={minutes === value}
            disabled={submitting}
            onClick={() => setLength(value)}
          >
            {label}
          </button>
        ))}
        <button
          type="button"
          className="nl-chip"
          disabled={submitting}
          onClick={() => form.setSessionEndTime(timeInZone(timeZone))}
        >
          Ends now
        </button>
      </div>
      {minutes !== undefined && minutes > LONG_SESSION && (
        <p className="nl-field__hint" role="status">That's {length(start, end)}. Check the times.</p>
      )}

      <TextField
        label="Goal"
        placeholder="e.g. leash walk, playgroup"
        value={form.sessionGoal}
        onChange={form.setSessionGoal}
        limit={FIELD_LIMITS.session_goal}
        disabled={submitting}
      />
      <TextField
        label="How did it go?"
        placeholder="What happened in the session"
        rows={3}
        value={form.sessionOutcome}
        onChange={form.setSessionOutcome}
        limit={FIELD_LIMITS.session_outcome}
        disabled={submitting}
      />
      <fieldset className="nl-field">
        <legend className="nl-field__label">Session</legend>
        <div className="nl-ratings">
          {[5, 4, 3, 2, 1].map((rating) => (
            <label key={rating} className={`nl-chip nl-chip--${RATINGS[rating].tone}`}>
              <input
                type="radio"
                name={`${fieldId}-rating`}
                checked={form.sessionRating === rating}
                disabled={submitting}
                onChange={() => form.setSessionRating(rating)}
              />
              {RATINGS[rating].label}
            </label>
          ))}
        </div>
      </fieldset>
      <TextField
        label="Other notes"
        placeholder="Kennel, food or anything else"
        rows={2}
        value={form.otherNotes}
        onChange={form.setOtherNotes}
        limit={FIELD_LIMITS.other_notes}
        disabled={submitting}
      />
    </>
  );

  const willTag = (type: 'behavior' | 'medical') =>
    form.findTagByType(options.availableTags, type) ? ` This note gets the ${type} tag.` : '';
  const escalations = (
    <>
      <p className="nl-field__hint">Only for something the team should know about. Leave both empty for a normal session.</p>
      <TextField
        label="Behavior"
        rows={4}
        hint={`Worth flagging to the behavior team?${willTag('behavior')}`}
        value={form.behaviorNotes}
        onChange={form.setBehaviorNotes}
        limit={FIELD_LIMITS.behavior_notes}
        disabled={submitting}
      />
      <TextField
        label="Medical"
        rows={4}
        hint={`A health concern for staff?${willTag('medical')}`}
        value={form.medicalNotes}
        onChange={form.setMedicalNotes}
        limit={FIELD_LIMITS.medical_notes}
        disabled={submitting}
      />
    </>
  );
  const escalationCount = [form.behaviorNotes, form.medicalNotes].filter((text) => text.trim()).length;
  const onEscalations = mode === 'structured' && form.tab === 'escalations';

  const extras = (
    <>
      {form.customTags.length > 0 && (
        <fieldset className="nl-field">
          <legend className="nl-field__label">Tags</legend>
          <div className="nl-chips">
            {form.customTags.map((tag) => (
              <label key={tag.id} className="nl-chip">
                <input
                  type="checkbox"
                  checked={form.selectedTags.includes(tag.id)}
                  disabled={submitting}
                  onChange={(e) =>
                    form.setSelectedTags((ids) => (e.target.checked ? [...ids, tag.id] : ids.filter((other) => other !== tag.id)))}
                />
                {tag.name}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {photoField}
    </>
  );

  return (
    <form id={id} className="nl-fields nl-note-form" onSubmit={submit} noValidate>
      {form.offeredDraft && (
        <div className="nl-draft" role="status">
          <p className="nl-draft__text">
            You have an unfinished session for this animal.
            {form.isDirty() && ' Restoring it replaces what you entered now.'}
          </p>
          <button type="button" className="nl-button" onClick={form.handleRestoreDraft}>Restore</button>
          <button type="button" className="nl-text-button" onClick={form.handleDismissDraft}>Delete it</button>
        </div>
      )}

      {mode === 'structured' && (
        <div className="nl-tabs" role="tablist" aria-label="Parts of the session">
          {(['session', 'escalations'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              id={`${fieldId}-${tab}`}
              className="nl-tabs__tab"
              aria-selected={form.tab === tab}
              aria-controls={`${fieldId}-panel`}
              onClick={() => form.setTab(tab)}
            >
              {tab === 'session' ? 'Session' : `Escalations${escalationCount ? ` ${escalationCount}` : ''}`}
            </button>
          ))}
        </div>
      )}

      <div
        className="nl-fields"
        {...(mode === 'structured' && {
          id: `${fieldId}-panel`, role: 'tabpanel', 'aria-labelledby': `${fieldId}-${form.tab}`,
        })}
      >
        {/* Kept while hidden, as it holds what was searched for. */}
        {animalField && <div hidden={onEscalations}>{animalField}</div>}
        {onEscalations ? escalations : (
          <>
            {mode === 'quick' ? (
              <TextField
                label="Note"
                placeholder="What should others know?"
                rows={5}
                value={form.commentText}
                onChange={form.setCommentText}
                disabled={submitting}
              />
            ) : (
              session
            )}
            {extras}
          </>
        )}
      </div>

      {problem && <p ref={problemRef} className="nl-note-form__problem" role="alert">{problem}</p>}
      <p className="nl-note-form__draft-saved" role="status">
        {form.draftSaved && !isEditMode ? 'Saved on this device' : ''}
      </p>
    </form>
  );
};

export default SessionForm;
