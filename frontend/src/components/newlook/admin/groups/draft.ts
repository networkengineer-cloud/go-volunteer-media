import type { Group } from '../../../../api/client';

export interface GroupDraft {
  name: string;
  description: string;
  has_protocols: boolean;
  scheduling_enabled: boolean;
  weekly_coverage_reminder_enabled: boolean;
  groupme_enabled: boolean;
  groupme_bot_id: string;
  image_url: string;
  hero_image_url: string;
}

export const draftOf = (group?: Group): GroupDraft => ({
  name: group?.name ?? '',
  description: group?.description ?? '',
  has_protocols: group?.has_protocols ?? false,
  scheduling_enabled: group?.scheduling_enabled ?? false,
  weekly_coverage_reminder_enabled: group?.weekly_coverage_reminder_enabled ?? false,
  groupme_enabled: group?.groupme_enabled ?? false,
  groupme_bot_id: group?.groupme_bot_id ?? '',
  image_url: group?.image_url ?? '',
  hero_image_url: group?.hero_image_url ?? '',
});

export type Field = keyof GroupDraft;

export const FIELDS = Object.keys(draftOf()) as Field[];

export const pick = (draft: GroupDraft, fields: readonly Field[]): Partial<GroupDraft> =>
  Object.fromEntries(fields.map((field) => [field, draft[field]]));

export type Problems = Partial<Record<'name' | 'groupme_bot_id', string>>;

export function problemsOf({ draft, latest }: GroupFormState, others: Group[]): Problems {
  const problems: Problems = {};
  const name = draft.name.trim();
  if (name !== latest.name) {
    const isTaken = others.some((other) => other.name.trim().toLowerCase() === name.toLowerCase());
    if (!name) problems.name = 'Enter a name.';
    else if ([...name].length < 2) problems.name = 'Use at least 2 characters.';
    else if (isTaken) problems.name = 'There is already a group with this name.';
  }
  if (draft.groupme_enabled) {
    const botId = draft.groupme_bot_id.trim();
    if (!botId) problems.groupme_bot_id = 'Enter the bot ID, or turn GroupMe off.';
    else if (!/^[0-9a-f]{26}$/i.test(botId)) problems.groupme_bot_id = "This isn't a bot ID. It has 26 characters: numbers and the letters a to f.";
  }
  return problems;
}

type Value = string | boolean;

export interface GroupFormState {
  draft: GroupDraft;
  // What the server has, as far as the form knows.
  latest: GroupDraft;
  // For a field someone changed: what the server can have without anybody else
  // changing it too. That is what it was before, and after an answer that got
  // lost also what was sent. Without an entry it is the latest.
  expected: Partial<Record<Field, Value[]>>;
}

export const formOf = (group?: Group): GroupFormState => ({ draft: draftOf(group), latest: draftOf(group), expected: {} });

export const changedIn = ({ draft, latest, expected }: GroupFormState) =>
  FIELDS.filter((field) => draft[field] !== latest[field] || expected[field]);

// Whether someone else changed a field that was changed here as well.
export const isTheirs = ({ draft, latest, expected }: GroupFormState, now: GroupDraft, field: Field) =>
  now[field] !== draft[field] && !(expected[field] ?? [latest[field]]).includes(now[field]);

// The form once the server's copy is newer: what someone changed here stays.
export function rebase(form: GroupFormState, now: GroupDraft): GroupFormState {
  const changed = changedIn(form);
  const theirs = changed.filter((field) => isTheirs(form, now, field));
  return {
    draft: { ...now, ...pick(form.draft, changed) },
    latest: now,
    expected: Object.fromEntries(theirs.map((field) => [field, form.expected[field] ?? [form.latest[field]]])),
  };
}

// What to send. What isn't on the page doesn't count: the weekly email without
// scheduling, and a bot ID that was typed before GroupMe was turned off. Emptying
// that field first takes it out.
export function wantedIn({ draft, latest, expected }: GroupFormState): GroupFormState {
  const botId = draft.groupme_bot_id.trim();
  const hidden: Field[] = [];
  if (!draft.scheduling_enabled) hidden.push('weekly_coverage_reminder_enabled');
  if (!draft.groupme_enabled && botId) hidden.push('groupme_bot_id');
  return {
    draft: {
      ...draft,
      name: draft.name === latest.name ? latest.name : draft.name.trim(),
      description: draft.description === latest.description ? latest.description : draft.description.trim(),
      groupme_bot_id: botId,
      ...pick(latest, hidden),
    },
    latest,
    expected: Object.fromEntries(Object.entries(expected).filter(([field]) => !hidden.includes(field as Field))),
  };
}

// Enough to tell two bots apart. Whoever has the whole ID can post to the chat.
export const maskedBotId = (botId: string) => `••••••••${botId.slice(-4)}`;
