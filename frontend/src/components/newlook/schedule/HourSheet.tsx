import React, { useState } from 'react';
import axios from 'axios';
import { scheduleApi } from '../../../api/client';
import { useAuth } from '../../../hooks/useAuth';
import { useToast } from '../../../hooks/useToast';
import { hoursTime } from '../../../pages/group/shiftBlocks';
import type { ShiftHour } from '../../../pages/group/shiftBlocks';
import { formatDisplayName } from '../../../utils/formatName';
import BottomSheet from '../BottomSheet';
import { CheckIcon, WarningIcon } from '../icons';
import { dayLabel, hoursAre, hoursLong } from './shifts';
import type { PersonShift } from './shifts';
import { useIsOver } from './useIsOver';
import './HourSheet.css';

// 'askAgain': the account of whoever covered was deleted.
export type HourAction = 'cover' | 'ask' | 'askAgain' | 'cancelAsk' | 'giveBack';

interface HourSheetProps {
  groupId: number;
  action: HourAction;
  // One person's hours on one day.
  hours: PersonShift[];
  // Shows what was saved, instead of a toast.
  onSaved?: (message: string) => void;
  onClose: () => void;
  // After saving, and after an attempt that shows the page is out of date.
  onDone: () => void;
}

interface Outcome {
  done: ShiftHour[];
  // Why some hours weren't saved.
  reason?: string;
}

const firstName = (name: string) => name.split(' ')[0];

const errorText = (error: unknown): string | undefined =>
  axios.isAxiosError(error) ? error.response?.data?.error : undefined;

// One is shown as it is, as it may end in someone's initial.
function sentences(...texts: (string | undefined)[]): string {
  const parts = texts.filter((text) => text !== undefined);
  return parts.length === 1 ? parts[0] : parts.map((part) => `${part.replace(/\.$/, '')}.`).join(' ');
}

const idsOf = (hours: PersonShift[]) => hours.map((hour) => hour.requestId!);

// Every action on some hours of a shift: which hours, and then one button.
const HourSheet: React.FC<HourSheetProps> = ({ groupId, action, hours: allHours, onSaved, onClose, onDone }) => {
  const toast = useToast();
  const { user } = useAuth();
  const isOver = useIsOver();
  // As it was on opening: an hour doesn't go away while someone is choosing.
  const [hours] = useState(() => {
    const left = allHours.filter((hour) => !isOver(hour));
    return left.length > 0 ? left : allHours;
  });
  const isMine = hours[0].person.id === user?.id;
  // Hours the person already has can't be covered.
  const free = action === 'cover' ? hours.filter((hour) => !hour.viewerIsBusy) : hours;
  const [ticked, setTicked] = useState(() =>
    // Giving back is about the hours you can't do, which usually isn't all.
    new Set(action === 'giveBack' && free.length > 1 ? [] : free.map(({ hour }) => hour)),
  );
  const [optional, setOptional] = useState(false);
  const [toOwner, setToOwner] = useState(false);
  const [busy, setBusy] = useState(false);

  const chosen = free.filter(({ hour }) => ticked.has(hour));
  const { date, person, other } = hours[0];
  const day = dayLabel(date);
  const time = hoursTime(chosen);
  // "1 – 4 PM" for one block, "2 hours" for more.
  const what = time.includes(',') ? hoursLong(chosen) : time;
  // Whose hours they were, for someone covering.
  const owner = other?.name ?? 'the other volunteer';
  // Unticked hours with ticked ones on both sides.
  const gaps = free.filter(
    ({ hour }) => !ticked.has(hour) && chosen.length > 0 && hour > chosen[0].hour && hour < chosen[chosen.length - 1].hour,
  );

  const text = {
    cover: {
      title: 'Cover this shift?',
      confirm: `Cover ${what}`,
      dismiss: 'Not now',
      saved: (done: string) => `You're covering ${day}, ${done} for ${person.name}`,
    },
    ask: {
      title: 'Ask for cover?',
      confirm: `Ask for ${what}`,
      dismiss: 'Not now',
      saved: (done: string) => `You asked for cover for ${day}, ${done}`,
    },
    askAgain: {
      title: 'Ask for cover again?',
      confirm: `Ask again for ${what}`,
      dismiss: 'Not now',
      saved: (done: string) => `You asked for cover again for ${day}, ${done}`,
    },
    cancelAsk: {
      title: isMine ? 'Cancel your ask?' : `Cancel ${firstName(person.name)}'s ask?`,
      confirm: `Cancel ask for ${what}`,
      dismiss: 'Keep asking',
      saved: (done: string) => `${isMine ? "You're" : `${person.name} is`} back on ${day}, ${done}`,
    },
    giveBack: {
      title: 'Give back hours?',
      confirm: `Give back ${what}`,
      dismiss: `Keep ${hours.length > 1 ? `all ${hoursLong(hours)}` : 'this shift'}`,
      saved: (done: string) => (toOwner ? `${owner} is back on ${day}, ${done}` : `${day}, ${done} needs cover again`),
    },
  }[action];

  const save = async (): Promise<Outcome> => {
    switch (action) {
      case 'cover': {
        const { data } = await scheduleApi.claimCoverageRequestsBatch(groupId, idsOf(chosen));
        return { done: data.claimed, reason: data.skipped[0]?.reason };
      }
      case 'ask': {
        const requests = chosen.map(({ date, hour }) => ({ date, hour }));
        const { data } = await scheduleApi.createCoverageRequestsBatch(groupId, requests, optional ? 'optional' : 'normal');
        return { done: data.created, reason: data.skipped[0]?.reason };
      }
      case 'cancelAsk': {
        const { data } = await scheduleApi.cancelCoverageRequestsBatch(groupId, idsOf(chosen));
        return { done: data.cancelled, reason: data.skipped[0]?.reason };
      }
      case 'askAgain':
      case 'giveBack': {
        // The API takes these one at a time.
        const outcome: Outcome = { done: [] };
        const giveBack = toOwner ? scheduleApi.cancelCoverageRequest : scheduleApi.reopenCoverageRequest;
        for (const hour of chosen) {
          try {
            await giveBack(groupId, hour.requestId!);
            outcome.done.push(hour);
          } catch (error) {
            outcome.reason = errorText(error) ?? 'please try again';
          }
        }
        return outcome;
      }
    }
  };

  const confirm = async () => {
    setBusy(true);
    try {
      const { done, reason } = await save();
      const missed = chosen.filter(({ hour }) => !done.some((saved) => saved.hour === hour));
      const problem = missed.length > 0 ? `${hoursTime(missed)} wasn't saved: ${reason ?? 'please try again'}` : undefined;
      if (done.length === 0) {
        toast.showError(problem!);
      } else {
        const left = hours.filter((hour) => !chosen.includes(hour));
        const stillOpen = action === 'cover' && left.length > 0 ? `${hoursAre(left)} still open` : undefined;
        const message = sentences(text.saved(hoursTime(done)), stillOpen, problem);
        if (onSaved) onSaved(message);
        else if (problem) toast.showWarning(message);
        else toast.showSuccess(message);
      }
    } catch (error) {
      console.error('Failed to save the shift:', error);
      toast.showError(errorText(error) ?? "Couldn't save this. Please try again.");
    }
    onDone();
  };

  const toggle = (hour: number) =>
    setTicked((shown) => {
      const next = new Set(shown);
      if (!next.delete(hour)) next.add(hour);
      return next;
    });

  const whose = action === 'cover' ? user && `You, ${formatDisplayName(user)}` : isMine ? undefined : person.name;
  const label =
    action === 'giveBack' ? (isMine ? "Tick the hours you can't do" : `Tick the hours ${firstName(person.name)} can't do`) : 'Hours';

  return (
    <BottomSheet
      isOpen
      onClose={() => !busy && onClose()}
      title={text.title}
      footer={
        <div className="nl-confirm__stack">
          <button
            type="button"
            className={`nl-button ${action === 'giveBack' ? 'nl-button--caution' : 'nl-button--main'}`}
            disabled={busy || chosen.length === 0}
            onClick={confirm}
          >
            {chosen.length === 0 ? 'Tick at least one hour' : text.confirm}
          </button>
          <button type="button" className="nl-button nl-button--plain" disabled={busy} onClick={onClose}>
            {text.dismiss}
          </button>
        </div>
      }
    >
      <dl className="nl-hours__facts">
        {whose && <div><dt>Who</dt><dd>{whose}</dd></div>}
        <div><dt>Date</dt><dd>{dayLabel(date, 'long')}</dd></div>
        <div><dt>Time</dt><dd>{chosen.length === 0 ? 'No hours yet' : `${time} (${hoursLong(chosen)})`}</dd></div>
        {action === 'cover' && <div><dt>For</dt><dd>{person.name}</dd></div>}
        {action === 'giveBack' && <div><dt>For</dt><dd>{owner}</dd></div>}
      </dl>

      <fieldset className="nl-hours" disabled={busy}>
        <legend className="nl-hours__label">{label}</legend>
        {hours.map((hour) => {
          const taken = !free.includes(hour);
          const isTicked = ticked.has(hour.hour);
          return (
            <label key={hour.hour} className={`nl-hour ${taken ? 'nl-hour--taken' : ''}`}>
              <input type="checkbox" checked={isTicked} disabled={taken} onChange={() => toggle(hour.hour)} />
              <span className="nl-hour__box" aria-hidden="true"><CheckIcon /></span>
              <span className="nl-hour__text">
                <span className="nl-hour__time">
                  {hoursTime([hour])}
                  {hour.optional && action === 'cover' && <span className="nl-badge">Optional</span>}
                </span>
                {taken && <span className="nl-card__meta">You're already on this hour</span>}
                {action === 'cover' && !taken && !isTicked && <span className="nl-card__meta">Stays open for someone else</span>}
              </span>
            </label>
          );
        })}
      </fieldset>

      {action === 'cover' && gaps.length > 0 && (
        <p className="nl-hours__warning" role="status">
          <WarningIcon />
          <span>
            That leaves {hoursTime(gaps)} open in the middle. {firstName(person.name)} may still need someone for it.
          </span>
        </p>
      )}
      {action === 'cover' && <p className="nl-hours__hint">You can give hours back from My shifts.</p>}

      {action === 'ask' && (
        <label className="nl-hour nl-hour--extra">
          <input type="checkbox" checked={optional} disabled={busy} onChange={(e) => setOptional(e.target.checked)} />
          <span className="nl-hour__box" aria-hidden="true"><CheckIcon /></span>
          <span className="nl-hour__text">
            <span className="nl-hour__time">Mark it optional</span>
            <span className="nl-card__meta">There are enough people without you</span>
          </span>
        </label>
      )}
      {action === 'cancelAsk' && !isMine && (
        <p className="nl-hours__hint">{firstName(person.name)} isn't told, so agree on it first.</p>
      )}
      {(action === 'ask' || action === 'askAgain') && <p className="nl-hours__hint">It's still your shift until someone covers it.</p>}

      {action === 'giveBack' && other && (
        <fieldset className="nl-hours nl-hours--who" disabled={busy}>
          <legend className="nl-hours__label">Who takes them?</legend>
          <div className="nl-chips">
            <label className="nl-chip">
              <input type="radio" name="give-back-to" checked={!toOwner} onChange={() => setToOwner(false)} />
              Anyone
            </label>
            <label className="nl-chip">
              <input type="radio" name="give-back-to" checked={toOwner} onChange={() => setToOwner(true)} />
              {owner} again
            </label>
          </div>
        </fieldset>
      )}
      {action === 'giveBack' && (
        <p className="nl-hours__hint">
          {toOwner
            ? `${firstName(owner)} isn't told, so agree on it first.`
            : 'They go back on Needs cover. You can give the same hour back twice a day at most.'}
        </p>
      )}
    </BottomSheet>
  );
};

export default HourSheet;
