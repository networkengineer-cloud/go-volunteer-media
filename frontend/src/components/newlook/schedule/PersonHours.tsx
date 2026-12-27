import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { scheduleApi } from '../../../api/client';
import type { PendingScheduleChange } from '../../../api/client';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { useToast } from '../../../hooks/useToast';
import { upcomingDatesForParity } from '../../../pages/group/scheduleGrid';
import { addDays } from '../../../utils/shelterTime';
import SkeletonLoader from '../../SkeletonLoader';
import { AlertIcon, ForwardIcon } from '../icons';
import { problemOf } from '../problemOf';
import { useIsDesktop } from '../useIsDesktop';
import { useLoad } from '../useLoad';
import Choices from './Choices';
import DayCard from './DayCard';
import HoursGrid from './HoursGrid';
import PickMessage from './PickMessage';
import type { Pick } from './PickMessage';
import { DAY_NAMES, dayLabel, monthDay } from './shifts';
import {
  NO_CHANGE, addRange, applyChange, changeLines, chooseRepeats, clearDay, daySummary, isSameDay, repeatsOf, slotsOf,
  spokenTime, startTime, takeOff, weekOf,
} from './weekHours';
import type { DayChange, DayHours } from './weekHours';

const MAX_DAYS_AHEAD = 366; // the API's

export type EditState = 'none' | 'unsaved' | 'saving';

interface Editing {
  // The hours as they are saved, once loaded. Those of the date before stay while others load.
  saved: DayHours[] | null;
  changed: Record<number, DayChange>;
  // The day that is open on a phone. Until someone chooses, the first with hours.
  open?: number | null;
  pick: Pick | null;
  starts: 'now' | 'date';
  date: string;
  problem: string;
  // Save was pressed before it could.
  waiting?: boolean;
}

const NOTHING: Editing = { saved: null, changed: {}, pick: null, starts: 'now', date: '', problem: '' };

interface PersonHoursProps {
  groupId: number;
  // Undefined for your own.
  memberId?: number;
  name: string;
  // "Your" or "Lee's"
  whose: string;
  today: string;
  version: number;
  onChanged: () => void;
  // Memoized by the caller.
  onEditState: (state: EditState) => void;
}

const listOf = (words: string[]) => `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;

// One person's regular hours: a day at a time on a phone, the week on desktop.
// It needs a key by person.
const PersonHours: React.FC<PersonHoursProps> = ({ groupId, memberId, name, whose, today, version, onChanged, onEditState }) => {
  const toast = useToast();
  const timeZone = useShelterTimeZone();
  const isDesktop = useIsDesktop();
  const isMine = memberId === undefined;

  const [editing, setEditing] = useState(NOTHING);
  const edit = (change: Partial<Editing>) => setEditing((shown) => ({ ...shown, problem: '', waiting: false, ...change }));
  const [saving, setSaving] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelled, setCancelled] = useState<number[]>([]);
  // For screen readers: what the last tap did.
  const [said, setSaid] = useState('');

  const { saved, changed, pick, starts, date, problem } = editing;
  const lastDate = addDays(today, MAX_DAYS_AHEAD);
  // The hours shown are those in force on that day, planned changes included.
  const futureDate = starts === 'date' && date > today && date <= lastDate ? date : undefined;

  const fetchHours = useCallback(
    (signal: AbortSignal) => {
      const options = { signal, date: futureDate };
      const request = memberId === undefined ? scheduleApi.getMine(groupId, options) : scheduleApi.getForMember(groupId, memberId, options);
      return request.then(({ data }) => weekOf(data.slots));
    },
    [groupId, memberId, futureDate],
  );
  const { data: loaded, failed, isLatest, missed } = useLoad(fetchHours, version);
  useLayoutEffect(() => {
    if (loaded) setEditing((shown) => ({ ...shown, saved: loaded, waiting: false }));
  }, [loaded]);
  const fetchChanges = useCallback(
    (signal: AbortSignal) => {
      const request = memberId === undefined ? scheduleApi.getMyPending(groupId, { signal }) : scheduleApi.getMemberPending(groupId, memberId, { signal });
      return request.then(({ data }) => data.changes);
    },
    [groupId, memberId],
  );
  const { data: planned, failed: plannedFailed } = useLoad(fetchChanges, version);
  const changes = planned?.filter(({ id }) => !cancelled.includes(id));

  // Buttons that go away hand the focus on.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (!focusNext.current) return;
    document.querySelector<HTMLElement>(focusNext.current)?.focus();
    focusNext.current = null;
  });

  // On the document, as Safari doesn't focus a button that is clicked.
  useEffect(() => {
    if (!pick) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // The message's Cancel goes away.
      if (document.activeElement?.closest('.nl-regular__message')) focusNext.current = `[data-hour="${pick.day}-${pick.hour}"]`;
      setEditing((shown) => ({ ...shown, pick: null }));
      setSaid('Nothing was added.');
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [pick]);

  const week = saved?.map((day, index) => applyChange(day, changed[index] ?? NO_CHANGE));
  const isChanged = (day: number) => Boolean(saved && week && !isSameDay(week[day], saved[day]));
  const anyChanged = DAY_NAMES.some((_, day) => isChanged(day));
  const editState = saving ? 'saving' : anyChanged || pick ? 'unsaved' : 'none';
  useEffect(() => onEditState(editState), [editState, onEditState]);

  if (!saved || !week) {
    return failed ? (
      <div className="nl-card nl-schedule__message" role="alert">
        <p>Couldn't load {isMine ? 'your' : whose} regular hours.</p>
        <button type="button" className="nl-button" onClick={onChanged}>Try again</button>
      </div>
    ) : (
      <div aria-busy="true"><SkeletonLoader variant="card" count={2} /></div>
    );
  }

  const firstWithHours = saved.findIndex(({ hours }) => hours.size > 0);
  // A range that was started on desktop goes on in its own day.
  const open = pick?.day ?? (editing.open === undefined ? (firstWithHours >= 0 ? firstWithHours : null) : editing.open);

  const changeDay = (day: number, to: (saved: DayHours, change: DayChange) => DayChange, more?: Partial<Editing>) => {
    if (saving) return;
    edit({ changed: { ...changed, [day]: to(saved[day], changed[day] ?? NO_CHANGE) }, pick: null, open: day, ...more });
  };

  const tap = (day: number, hour: number) => {
    if (saving) return;
    const dayName = DAY_NAMES[day];
    if (pick?.day === day) {
      changeDay(day, (shown, change) => addRange(shown, change, pick.hour, hour));
      setSaid(`${dayName} ${spokenTime(day, pick.hour, hour)} added.`);
    } else if (week[day].hours.has(hour)) {
      changeDay(day, (shown, change) => takeOff(shown, change, hour));
      setSaid(`${dayName} ${spokenTime(day, hour)} taken off.`);
    } else {
      edit({ pick: { day, hour }, open: day });
      setSaid(
        isDesktop
          ? `${dayName} from ${startTime(hour)}. Now click the last hour, or click ${startTime(hour)} again for just that hour. Escape cancels.`
          : `From ${startTime(hour)}. Now tap the last hour, or tap ${spokenTime(day, hour)} again for just that hour.`,
      );
    }
  };

  const cancelPick = () => {
    if (pick) focusNext.current = `[data-hour="${pick.day}-${pick.hour}"]`;
    edit({ pick: null });
    setSaid('Nothing was added.');
  };

  // Until the hours of that day are there, as they are now, saving could bring
  // back what was cancelled or changed meanwhile.
  const canSave = !saving && !cancelling && isLatest;
  const isLoading = !isLatest && !failed && !missed;

  const save = async () => {
    if (!canSave) {
      if (isLoading) edit({ waiting: true });
      return;
    }
    const unfit =
      pick ? `You started on ${DAY_NAMES[pick.day]} at ${startTime(pick.hour)}. Choose the last hour too, or cancel that.`
      : !anyChanged ? 'Nothing to save yet: these are the hours that are saved already.'
      : starts === 'date' && !date ? 'Choose the day it starts.'
      : starts === 'date' && date < today ? 'Choose today or a later day.'
      : starts === 'date' && date > lastDate ? 'Choose a day within a year from now.'
      : '';
    if (unfit) {
      edit({ problem: unfit });
      return;
    }
    setSaving(true);
    edit({});
    const slots = slotsOf(week);
    try {
      const { data } = await (memberId === undefined
        ? scheduleApi.updateMine(groupId, slots, futureDate)
        : scheduleApi.updateForMember(groupId, memberId, slots, futureDate));
      const what = `${whose} regular hours`;
      if (data.pending_change) toast.showSuccess(`${what} change on ${dayLabel(data.pending_change.effective_date)}`);
      else if (data.unchanged && futureDate) toast.showInfo(`${what} stay the same on ${dayLabel(futureDate)}, so nothing is planned for that day`);
      else toast.showSuccess(`${what} are saved`);
      setEditing((shown) => ({ ...NOTHING, open: shown.open, saved: weekOf(data.slots) }));
      onChanged();
    } catch (error) {
      console.error('Failed to save regular hours:', error);
      edit({ problem: problemOf(error, "Couldn't save this. Please try again.") });
    } finally {
      setSaving(false);
    }
  };

  const cancelChange = async ({ id, effective_date }: PendingScheduleChange) => {
    if (cancelling || saving) return;
    setCancelling(true);
    try {
      await (memberId === undefined ? scheduleApi.cancelMyPending(groupId, id) : scheduleApi.cancelMemberPending(groupId, memberId, id));
      toast.showSuccess(`The change from ${dayLabel(effective_date)} is cancelled`);
      setCancelled((ids) => [...ids, id]);
      focusNext.current = '#nl-regular-starts';
      // The hours of a later date, and the changes after it, were built on it.
      onChanged();
    } catch (error) {
      console.error('Failed to cancel a change of regular hours:', error);
      toast.showError(problemOf(error, "Couldn't cancel this. Please try again."));
    } finally {
      setCancelling(false);
    }
  };

  const weekDates = (parity: 'a' | 'b') => listOf(upcomingDatesForParity(parity, 3, timeZone).map(monthDay));
  const weeksText = (
    <p className="nl-regular__weeks">
      <strong>Week A</strong> is the weeks of {weekDates('a')}. <strong>Week B</strong> is the weeks of {weekDates('b')}.
    </p>
  );

  const mixedNote = (days: number[]) => {
    const names = days.map((day) => DAY_NAMES[day]);
    const ways = days.length === 1 && new Set(week[days[0]].hours.values()).size === 2 ? 'two' : 'different';
    return (
      <div className="nl-regular__note">
        <AlertIcon />
        <span>
          {whose} {names.length === 1 ? names[0] : listOf(names)} hours repeat in {ways} ways. Pick one below to make them all the
          same, or leave them as they are.
        </span>
      </div>
    );
  };
  const mixedDays = DAY_NAMES.map((_, day) => day).filter((day) => repeatsOf(week[day]) === null);
  // The way is for the whole day, so a range that was started goes on.
  const onRepeats = (day: number, way: DayHours['repeats']) =>
    changeDay(day, (shown, change) => chooseRepeats(shown, change, way), { pick });

  const startsCard = (
    <section className="nl-card nl-regular__card">
      <h2 id="nl-regular-starts" className="nl-regular__card-title" tabIndex={-1}>When it starts</h2>
      <Choices
        legend="When it starts"
        hideLegend
        options={[['now', 'Right away'], ['date', 'On a date']]}
        value={starts}
        disabled={saving}
        onChange={(value) => edit({ starts: value })}
      />
      {starts === 'date' && (
        <label className="nl-field">
          <span className="nl-field__label">Starts on</span>
          <input
            type="date"
            className="nl-field__input"
            min={today}
            max={lastDate}
            value={date}
            disabled={saving}
            onChange={(event) => edit({ date: event.target.value })}
          />
        </label>
      )}
      {futureDate && (
        <p className="nl-regular__hint">
          Until then {isMine ? 'your' : whose} shifts stay as they are now.
          {changes?.some(({ effective_date }) => effective_date <= futureDate) &&
            ' The hours shown are those planned for that day, with your changes on top.'}
        </p>
      )}
    </section>
  );

  const saveBlock = (
    <div className="nl-regular__save">
      {problem && <p className="nl-regular__problem" role="alert">{problem}</p>}
      {(failed || missed) && (
        <div role="alert">
          <p className="nl-regular__problem">Couldn't load the {futureDate ? 'hours for that day' : 'latest hours'}, so you can't save yet.</p>
          <button
            type="button"
            className="nl-text-button"
            onClick={() => {
              focusNext.current = '.nl-regular__save .nl-button--main';
              onChanged();
            }}
          >
            Try again
          </button>
        </div>
      )}
      <p className="nl-regular__hint" role="status">{editing.waiting && isLoading && 'Loading the latest hours. Then you can save.'}</p>
      {/* Not disabled, which would take the focus away. */}
      <button type="button" className="nl-button nl-button--main" aria-disabled={!canSave} onClick={save}>
        {saving ? 'Saving…' : 'Save regular hours'}
      </button>
      {anyChanged && !problem && !saving && <p className="nl-regular__hint">{isMine ? 'Your' : 'These'} changes aren't saved yet.</p>}
    </div>
  );

  const comingCard = (plannedFailed || (changes && changes.length > 0)) && (
    <section className="nl-card nl-regular__card">
      <h2 className="nl-regular__card-title">Coming changes</h2>
      {plannedFailed && <p role="alert">Couldn't load the coming changes.</p>}
      {changes?.map((change) => {
        const lines = changeLines(change);
        return (
          <div key={change.id} className="nl-regular__change">
            <div>
              <strong>From {dayLabel(change.effective_date)}</strong>
              {lines.map((line) => <span key={line} className="nl-card__meta">{line}</span>)}
              {lines.length === 0 && <span className="nl-card__meta">The same hours as before</span>}
            </div>
            <button
              type="button"
              className="nl-text-button nl-text-button--danger"
              aria-label={`Cancel change from ${dayLabel(change.effective_date)}`}
              aria-disabled={cancelling || saving}
              onClick={() => cancelChange(change)}
            >
              {isDesktop ? 'Cancel' : 'Cancel change'}
            </button>
          </div>
        );
      })}
    </section>
  );

  const live = <p className="nl-visually-hidden" role="status">{said}</p>;

  if (isDesktop) {
    return (
      <>
        <section className="nl-card nl-regular__week">
          {live}
          <div className="nl-regular__head">
            <h2 className="nl-regular__title">{name}</h2>
            {isMine && <span className="nl-regular__summary">your hours</span>}
          </div>
          <PickMessage pick={pick} onCancel={cancelPick}>{mixedDays.length > 0 && mixedNote(mixedDays)}</PickMessage>
          <HoursGrid week={week} whose={whose} pick={pick} onTap={tap} onRepeats={onRepeats} />
          <p className="nl-regular__hint">
            Weekdays end at 6:30 PM and weekends at 4:30 PM, so the last hour of each day runs 90 minutes. Shaded hours are closed.
          </p>
        </section>
        <div className="nl-regular__side">
          {startsCard}
          {saveBlock}
          {comingCard}
          <section className="nl-card nl-regular__card">{weeksText}</section>
        </div>
      </>
    );
  }

  return (
    <>
      {live}
      {weeksText}
      {open !== null && (
        <DayCard
          day={open}
          hours={week[open]}
          whose={whose}
          note={mixedDays.includes(open) && mixedNote([open])}
          pick={pick}
          onTap={tap}
          onCancelPick={cancelPick}
          onRepeats={onRepeats}
          onClear={(day) => {
            if (saving) return;
            focusNext.current = '#nl-regular-day';
            changeDay(day, clearDay);
            setSaid(`${DAY_NAMES[day]} cleared.`);
          }}
          onDone={() => {
            focusNext.current = `[data-day="${open}"]`;
            edit({ open: null, pick: null });
          }}
        />
      )}
      <ul className="nl-regular__days">
        {DAY_NAMES.map((dayName, day) =>
          day === open ? null : (
            <li key={dayName}>
              <button
                type="button"
                className="nl-regular__row"
                data-day={day}
                onClick={() => {
                  focusNext.current = '#nl-regular-day';
                  edit({ open: day, pick: null });
                }}
              >
                <span>
                  <strong>{dayName}</strong>{' '}
                  <span className="nl-regular__row-hours">
                    {daySummary(day, week[day])}
                    {isChanged(day) && ' · Not saved yet'}
                  </span>
                </span>
                <ForwardIcon />
              </button>
            </li>
          ),
        )}
      </ul>
      {startsCard}
      {saveBlock}
      {comingCard}
    </>
  );
};

export default PersonHours;
