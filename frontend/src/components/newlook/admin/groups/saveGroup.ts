import axios from 'axios';
import { groupsApi } from '../../../../api/client';
import { logFailure } from '../../logFailure';
import { whyNot } from '../../photos/uploads';
import { changedIn, draftOf, isTheirs, pick } from './draft';
import type { Field, GroupDraft, GroupFormState } from './draft';

export interface Failure {
  title: string;
  reason: string;
}

// What the API saves in one request. The other two have one each.
const DETAILS = ['name', 'description', 'has_protocols', 'groupme_enabled', 'groupme_bot_id', 'image_url', 'hero_image_url'] as const;

const detailsOf = (draft: GroupDraft) => [
  draft.name, draft.description, draft.image_url, draft.hero_image_url,
  draft.has_protocols, draft.groupme_bot_id, draft.groupme_enabled,
] as const;

const noAnswer = (error: unknown) => axios.isAxiosError(error) && !error.response;

function failureOf(error: unknown, what: string, isNewName = false): Failure {
  // Not the whole error, which holds the bot ID.
  logFailure('Failed to save the group:', error);
  if (noAnswer(error)) {
    return { title: `${what} may not be saved.`, reason: 'The connection dropped before we heard back. Try again.' };
  }
  const isMaybeTaken = isNewName && axios.isAxiosError(error) && error.response?.status === 500;
  return {
    title: `${what} wasn't saved.`,
    reason: `${whyNot(error)}${isMaybeTaken ? ' A deleted group keeps its name, so another name may work.' : ''}`,
  };
}

// The others are on or off, so two people who change one agree.
const CAN_DIFFER: Partial<Record<Field, string>> = {
  name: 'the name',
  description: 'the description',
  groupme_bot_id: 'the GroupMe bot ID',
  image_url: 'the card picture',
  hero_image_url: 'the banner',
};

function changedByOthers(field: Field, now: GroupDraft): Failure {
  const isText = field === 'name' || field === 'description';
  return {
    title: `Someone else changed ${CAN_DIFFER[field] ?? 'this'}.`,
    reason: `${isText ? (now[field] ? `It says “${now[field]}” now. ` : 'It is empty now. ') : ''}Save again to use yours, or cancel to keep theirs.`,
  };
}

// Saves what changed, each part on its own, and gives the form as it is after that.
export async function saveGroup(id: number, form: GroupFormState, loaded?: GroupDraft) {
  const { draft } = form;
  const mine = changedIn(form);
  if (mine.length === 0) return { form, failures: [] };
  // Turning GroupMe on is about the bot ID on the page, also when that isn't changed.
  const turnsOnGroupMe = draft.groupme_enabled && mine.includes('groupme_enabled');
  if (turnsOnGroupMe && !mine.includes('groupme_bot_id')) mine.push('groupme_bot_id');

  // The request for the details holds all of them, so what didn't change here goes
  // as the server has it now.
  let now: GroupDraft;
  try {
    now = loaded ?? draftOf((await groupsApi.getById(id)).data);
  } catch (error) {
    logFailure('Failed to load the group before saving it:', error);
    return { form, failures: [{ title: "Your changes weren't saved.", reason: `${whyNot(error)} Try again.` }] };
  }
  // What someone else changed as well isn't overwritten before the person has seen that.
  const theirs = mine.filter((field) => isTheirs(form, now, field));
  const failures = theirs.map((field) => changedByOthers(field, now));
  // Or GroupMe would post with their bot, or with none.
  const waits = (field: Field) => field === 'groupme_enabled' && turnsOnGroupMe && theirs.includes('groupme_bot_id');
  const toSend = mine.filter((field) => now[field] !== draft[field] && !theirs.includes(field) && !waits(field));
  const expected: GroupFormState['expected'] = {};
  const isLost = (field: Field) => {
    expected[field] = [now[field], draft[field]];
  };

  const details = DETAILS.filter((field) => toSend.includes(field));
  if (details.length > 0) {
    const wanted = { ...now, ...pick(draft, details) };
    try {
      await groupsApi.update(id, ...detailsOf(wanted));
      now = wanted;
    } catch (error) {
      failures.push(failureOf(error, 'The group', details.includes('name')));
      if (noAnswer(error)) details.forEach(isLost);
    }
  }
  const switches = [
    ['scheduling_enabled', 'Scheduling', groupsApi.updateScheduling],
    ['weekly_coverage_reminder_enabled', 'The weekly cover email', groupsApi.updateWeeklyCoverageReminder],
  ] as const;
  for (const [field, what, send] of switches) {
    if (!toSend.includes(field)) continue;
    try {
      await send(id, draft[field]);
      now = { ...now, [field]: draft[field] };
    } catch (error) {
      failures.push(failureOf(error, what));
      if (noAnswer(error)) isLost(field);
    }
  }
  // What isn't saved stays as it was typed.
  return { form: { draft: { ...now, ...pick(draft, mine) }, latest: now, expected }, failures };
}

// A new group is there once the first request worked. What fails after that can
// be done on its own page.
export async function addGroup(draft: GroupDraft): Promise<{ id: number; failures: Failure[] } | { id?: never; failures: Failure[] }> {
  try {
    const { data } = await groupsApi.create(...detailsOf(draft));
    const added = draftOf(data);
    const switches = pick(draft, ['scheduling_enabled', 'weekly_coverage_reminder_enabled']);
    const { failures } = await saveGroup(data.id, { draft: { ...added, ...switches }, latest: added, expected: {} }, added);
    return { id: data.id, failures };
  } catch (error) {
    const { title, reason } = failureOf(error, 'The group', true);
    return {
      failures: [noAnswer(error)
        ? { title: 'The group may not be added.', reason: 'The connection dropped before we heard back. Look for it in the list before you try again.' }
        : { title: title.replace('saved', 'added'), reason }],
    };
  }
}
