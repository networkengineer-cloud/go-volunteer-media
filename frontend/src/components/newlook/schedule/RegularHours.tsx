import React, { useCallback, useEffect, useRef, useState } from 'react';
import { groupsApi, scheduleApi } from '../../../api/client';
import type { GroupMember, PendingScheduleChange } from '../../../api/client';
import { useAuth } from '../../../hooks/useAuth';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { useToast } from '../../../hooks/useToast';
import { upcomingDatesForParity } from '../../../pages/group/scheduleGrid';
import { formatDisplayName } from '../../../utils/formatName';
import { addDays } from '../../../utils/shelterTime';
import SkeletonLoader from '../../SkeletonLoader';
import ConfirmFooter from '../ConfirmFooter';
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
  addRange, changeLines, clearDay, daySummary, isSameDay, repeatsOf, setRepeats, slotsOf, spokenTime, startTime, takeOff, weekOf,
} from './weekHours';
import type { DayHours } from './weekHours';
import './RegularHours.css';

const MAX_DAYS_AHEAD = 366; // the API's

// What someone is changing, which starts over for another person.
interface Editing {
  // The hours as they are saved, once loaded.
  saved: DayHours[] | null;
  // The days that were changed. They stay when the saved hours load again, as
  // they do for another start date.
  changed: Record<number, DayHours>;
  // The day that is open on a phone. Until someone chooses, the first with hours.
  open?: number | null;
  pick: Pick | null;
  starts: 'now' | 'date';
  date: string;
  problem: string;
}

const NOTHING: Editing = { saved: null, changed: {}, pick: null, starts: 'now', date: '', problem: '' };

interface RegularHoursProps {
  groupId: number;
  userId: number;
  canManage: boolean;
  today: string;
  version: number;
  onChanged: () => void;
}

const listOf = (words: string[]) => `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;

// Someone's regular hours: a day at a time on a phone, the week on desktop. For
// group admins also those of anyone in the group.
const RegularHours: React.FC<RegularHoursProps> = ({ groupId, userId, canManage, today, version, onChanged }) => {
  const { user } = useAuth();
  const toast = useToast();
  const timeZone = useShelterTimeZone();
  const isDesktop = useIsDesktop();

  // Whose hours. Null is your own.
  const [person, setPerson] = useState<GroupMember | null>(null);
  const [askingFor, setAskingFor] = useState<GroupMember | null | undefined>();
  const [editing, setEditing] = useState(NOTHING);
  const edit = (change: Partial<Editing>) => setEditing((shown) => ({ ...shown, problem: '', ...change }));
  const [saving, setSaving] = useState(false);
  const [cancelling, setCancelling] = useState<number | null>(null);
  const [cancelled, setCancelled] = useState<number[]>([]);
  // For screen readers: what the last tap did.
  const [said, setSaid] = useState('');

  const { saved, changed, pick, starts, date, problem } = editing;
  const lastDate = addDays(today, MAX_DAYS_AHEAD);
  // The hours shown are those in force on that day, planned changes included.
  const futureDate = starts === 'date' && date > today && date <= lastDate ? date : undefined;
  const memberId = person?.user_id;

  const fetchMembers = useCallback(
    () => (canManage ? groupsApi.getMembers(groupId).then(({ data }) => data) : Promise.resolve([])),
    [groupId, canManage],
  );
  const { data: members, failed: membersFailed } = useLoad(fetchMembers, 0);
  const fetchHours = useCallback(
    (signal: AbortSignal) => {
      const options = { signal, date: futureDate };
      const request = memberId === undefined ? scheduleApi.getMine(groupId, options) : scheduleApi.getForMember(groupId, memberId, options);
      return request.then(({ data }) => weekOf(data.slots));
    },
    [groupId, memberId, futureDate],
  );
  const { data: loaded, failed } = useLoad(fetchHours, version);
  // Those of the date before stay while others load.
  useEffect(() => {
    if (loaded) setEditing((shown) => ({ ...shown, saved: loaded }));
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
  const page = useRef<HTMLDivElement>(null);
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (!focusNext.current) return;
    page.current?.querySelector<HTMLElement>(focusNext.current)?.focus();
    focusNext.current = null;
  });

  // On the document, as Safari doesn't focus a button that is clicked.
  useEffect(() => {
    if (!pick) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // The message's Cancel goes away.
      if (document.activeElement?.closest('.nl-hours__message')) focusNext.current = `[data-hour="${pick.day}-${pick.hour}"]`;
      setEditing((shown) => ({ ...shown, pick: null }));
      setSaid('Nothing was added.');
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [pick]);

  const firstName = person && (person.first_name?.trim() || person.username);
  const whose = firstName ? `${firstName}'s` : 'Your';

  const week = saved?.map((day, index) => changed[index] ?? day);
  const isChanged = (day: number) => Boolean(saved && changed[day] && !isSameDay(changed[day], saved[day]));
  const anyChanged = DAY_NAMES.some((_, day) => isChanged(day));
  const firstWithHours = saved?.findIndex(({ hours }) => hours.size > 0) ?? -1;
  const open = editing.open === undefined ? (firstWithHours >= 0 ? firstWithHours : null) : editing.open;

  const changeDay = (day: number, hours: DayHours) => {
    if (!saving) edit({ changed: { ...changed, [day]: hours }, pick: null, open });
  };

  const tap = (day: number, hour: number) => {
    if (!week || saving) return;
    const name = DAY_NAMES[day];
    if (pick?.day === day) {
      changeDay(day, addRange(week[day], pick.hour, hour));
      setSaid(`${name} ${spokenTime(day, pick.hour, hour)} added.`);
    } else if (week[day].hours.has(hour)) {
      changeDay(day, takeOff(week[day], hour));
      setSaid(`${name} ${spokenTime(day, hour)} taken off.`);
    } else {
      edit({ pick: { day, hour }, open });
      setSaid(
        isDesktop
          ? `${name} from ${startTime(hour)}. Now click the last hour, or click ${startTime(hour)} again for just that hour. Escape cancels.`
          : `From ${startTime(hour)}. Now tap the last hour, or tap ${spokenTime(day, hour)} again for just that hour.`,
      );
    }
  };

  const cancelPick = () => {
    if (pick) focusNext.current = `[data-hour="${pick.day}-${pick.hour}"]`;
    edit({ pick: null });
    setSaid('Nothing was added.');
  };

  const switchTo = (to: GroupMember | null) => {
    setPerson(to);
    setAskingFor(undefined);
    setEditing(NOTHING);
    setSaid('');
  };

  const save = async () => {
    if (!week) return;
    const unfit =
      pick ? `You started on ${DAY_NAMES[pick.day]} at ${startTime(pick.hour)}. Choose the last hour too, or cancel that.`
      : !anyChanged ? "Nothing to save yet: these are the hours that are saved already."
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
      const what = person ? `${whose} regular hours` : 'Your regular hours';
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
    setCancelling(id);
    try {
      await (memberId === undefined ? scheduleApi.cancelMyPending(groupId, id) : scheduleApi.cancelMemberPending(groupId, memberId, id));
      toast.showSuccess(`The change from ${dayLabel(effective_date)} is cancelled`);
      setCancelled((ids) => [...ids, id]);
      focusNext.current = '.nl-hours__save button';
      // The hours of a later date, and the changes after it, were built on it.
      onChanged();
    } catch (error) {
      console.error('Failed to cancel a change of regular hours:', error);
      toast.showError(problemOf(error, "Couldn't cancel this. Please try again."));
    } finally {
      setCancelling(null);
    }
  };

  const others = members?.filter(({ user_id }) => user_id !== userId) ?? [];
  const shortName = (member: GroupMember) => formatDisplayName({ first_name: '', last_name: '', ...member });
  // Two people can share a first name and an initial.
  const optionName = (member: GroupMember) =>
    others.some((other) => other !== member && shortName(other) === shortName(member))
      ? `${[member.first_name, member.last_name].filter(Boolean).join(' ')} (${member.username})`
      : shortName(member);
  const myName = user ? formatDisplayName(user) : 'You';

  const whoseCard = canManage && (
    <section className="nl-card nl-hours__card">
      <label className="nl-field">
        <span className="nl-field__label">Whose hours</span>
        <span className="nl-hours__select">
          <select
            className="nl-field__input"
            value={(askingFor === undefined ? person : askingFor)?.user_id ?? ''}
            disabled={saving}
            onChange={(event) => {
              const to = others.find(({ user_id }) => String(user_id) === event.target.value) ?? null;
              if (to === person) setAskingFor(undefined);
              else if (anyChanged || pick) setAskingFor(to);
              else switchTo(to);
            }}
          >
            <option value="">{myName} (you)</option>
            {others.map((member) => <option key={member.user_id} value={member.user_id}>{optionName(member)}</option>)}
          </select>
          <ForwardIcon />
        </span>
      </label>
      {askingFor !== undefined && (
        <ConfirmFooter
          question={`${whose} changes aren't saved yet.`}
          confirmLabel="Drop them"
          cancelLabel="Keep changing"
          onConfirm={() => {
            focusNext.current = '.nl-hours__select select';
            switchTo(askingFor);
          }}
          onCancel={() => {
            focusNext.current = '.nl-hours__select select';
            setAskingFor(undefined);
          }}
        />
      )}
      {membersFailed ? (
        <span className="nl-field__hint" role="alert">The members couldn't be loaded. Please try again later.</span>
      ) : (
        <span className="nl-field__hint">Group admins can change anyone in the group.</span>
      )}
    </section>
  );

  if (!week) {
    return (
      <div ref={page} className="nl-hours">
        {whoseCard}
        {failed ? (
          <div className="nl-card nl-schedule__message" role="alert">
            <p>Couldn't load {person ? `${whose} regular hours` : 'your regular hours'}.</p>
            <button type="button" className="nl-button" onClick={onChanged}>Try again</button>
          </div>
        ) : (
          <div aria-busy="true"><SkeletonLoader variant="card" count={2} /></div>
        )}
      </div>
    );
  }

  const weekDates = (parity: 'a' | 'b') => listOf(upcomingDatesForParity(parity, 3, timeZone).map(monthDay));
  const weeksText = (
    <p className="nl-hours__weeks">
      <strong>Week A</strong> is the weeks of {weekDates('a')}. <strong>Week B</strong> is the weeks of {weekDates('b')}.
    </p>
  );

  const mixedNote = (days: number[]) => {
    const names = days.map((day) => DAY_NAMES[day]);
    const ways = days.length === 1 && new Set(week[days[0]].hours.values()).size === 2 ? 'two' : 'different';
    return (
      <div className="nl-hours__note">
        <AlertIcon />
        <span>
          {whose} {names.length === 1 ? names[0] : listOf(names)} hours repeat in {ways} ways. Pick one below to make them all the
          same, or leave them as they are.
        </span>
      </div>
    );
  };
  const mixedDays = DAY_NAMES.map((_, day) => day).filter((day) => repeatsOf(week[day]) === null);

  const startsCard = (
    <section className="nl-card nl-hours__card">
      <h2 className="nl-hours__card-title">When it starts</h2>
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
        <p className="nl-hours__hint">
          Until then {person ? whose : 'your'} shifts stay as they are now.
          {changes?.some(({ effective_date }) => effective_date <= futureDate) && ' The hours shown include the changes planned by that day.'}
        </p>
      )}
      {failed && (
        <div role="alert">
          <p className="nl-hours__problem">Couldn't load the hours for that day.</p>
          <button type="button" className="nl-text-button" onClick={onChanged}>Try again</button>
        </div>
      )}
    </section>
  );

  const saveBlock = (
    <div className="nl-hours__save">
      {problem && <p className="nl-hours__problem" role="alert">{problem}</p>}
      <button type="button" className="nl-button nl-button--main" disabled={saving || !loaded} onClick={save}>
        {saving ? 'Saving…' : 'Save regular hours'}
      </button>
      {anyChanged && !problem && !saving && <p className="nl-hours__hint">Your changes aren't saved yet.</p>}
    </div>
  );

  const comingCard = (plannedFailed || (changes && changes.length > 0)) && (
    <section className="nl-card nl-hours__card">
      <h2 className="nl-hours__card-title">Coming changes</h2>
      {plannedFailed && <p role="alert">Couldn't load the coming changes.</p>}
      {changes?.map((change) => {
        const lines = changeLines(change);
        return (
          <div key={change.id} className="nl-hours__change">
            <div>
              <strong>From {dayLabel(change.effective_date)}</strong>
              {lines.map((line) => <span key={line} className="nl-card__meta">{line}</span>)}
              {lines.length === 0 && <span className="nl-card__meta">The same hours as before</span>}
            </div>
            <button
              type="button"
              className="nl-text-button nl-text-button--danger"
              aria-label={`Cancel change from ${dayLabel(change.effective_date)}`}
              disabled={cancelling !== null}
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
      <div ref={page} className="nl-hours nl-hours--desktop">
        {live}
        <section className="nl-card nl-hours__week">
          <div className="nl-hours__head">
            <h2 className="nl-hours__title">{person ? shortName(person) : myName}</h2>
            {!person && <span className="nl-hours__summary">your hours</span>}
          </div>
          <PickMessage pick={pick} onCancel={cancelPick}>{mixedDays.length > 0 && mixedNote(mixedDays)}</PickMessage>
          <HoursGrid
            week={week}
            whose={whose}
            pick={pick}
            onTap={tap}
            onRepeats={(day, cadence) => changeDay(day, setRepeats(week[day], cadence))}
          />
          <p className="nl-hours__hint">
            Weekdays end at 6:30 PM and weekends at 4:30 PM, so the last hour of each day runs 90 minutes. Shaded hours are closed.
          </p>
        </section>
        <div className="nl-hours__side">
          {whoseCard}
          {startsCard}
          {saveBlock}
          {comingCard}
          <section className="nl-card nl-hours__card">{weeksText}</section>
        </div>
      </div>
    );
  }

  return (
    <div ref={page} className="nl-hours">
      {live}
      {whoseCard}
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
          onRepeats={(day, cadence) => changeDay(day, setRepeats(week[day], cadence))}
          onClear={(day) => {
            if (saving) return;
            focusNext.current = '#nl-hours-day';
            changeDay(day, clearDay(week[day]));
            setSaid(`${DAY_NAMES[day]} cleared.`);
          }}
          onDone={() => {
            focusNext.current = `[data-day="${open}"]`;
            edit({ open: null, pick: null });
          }}
        />
      )}
      <ul className="nl-hours__days">
        {DAY_NAMES.map((name, day) =>
          day === open ? null : (
            <li key={name}>
              <button
                type="button"
                className="nl-hours__row"
                data-day={day}
                onClick={() => {
                  focusNext.current = '#nl-hours-day';
                  edit({ open: day, pick: null });
                }}
              >
                <span>
                  <strong>{name}</strong>{' '}
                  <span className="nl-hours__row-hours">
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
    </div>
  );
};

export default RegularHours;
