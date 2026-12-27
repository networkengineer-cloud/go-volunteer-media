import axios from 'axios';
import { animalCommentsApi, animalsApi, animalTagsApi, commentTagsApi, scriptsApi } from '../../../api/client';
import type { Animal } from '../../../api/client';
import { calculateQuarantineEndDateISO, formatCalendarDate } from '../../../utils/dateUtils';
import { whyNot } from '../photos/uploads';
import { draftOf, entersQuarantine, inQuarantine, requestOf, withoutQuarantine } from './draft';
import type { AnimalDraft } from './draft';

export type Part = 'tags' | 'protocol document' | 'note about the bite' | 'scripts';

export interface SaveResult {
  animalId: number;
  // What is on the server now.
  saved: AnimalDraft;
  failed: { part: Part; why: string }[];
  // The note about the bite still has to be written.
  noteDue: boolean;
}

// The animal was sent, but nobody knows whether it arrived: the connection dropped
// before the answer. Look with findOut before sending it again, as adding it twice
// would also email the group about a quarantine twice.
export class Unanswered extends Error {
  readonly sent: AnimalDraft;
  // For a new one, the animals that had its name before.
  readonly before?: number[];

  constructor(error: unknown, sent: AnimalDraft, before?: number[]) {
    super('The animal may have been saved', { cause: error });
    this.sent = sent;
    this.before = before;
  }
}

async function send<T>(request: () => Promise<T>, sent: AnimalDraft, before?: number[]): Promise<T> {
  try {
    return await request();
  } catch (error) {
    const isUnanswered = axios.isAxiosError(error) && (!error.response || error.response.status >= 500);
    throw isUnanswered ? new Unanswered(error, sent, before) : error;
  }
}

const sameName = async (groupId: number, name: string) => (await animalsApi.checkDuplicates(groupId, name.trim())).data.animals;

// Another animal got the name of the one that was being added. It must not be
// taken for that one, or this form would write over it.
export class NameTaken extends Error {
  readonly animal: string;

  constructor(animal: string) {
    super('Another animal has this name');
    this.animal = animal;
  }
}

const isSameBite = (now: AnimalDraft, sent: AnimalDraft) =>
  inQuarantine(now) && now.biteDate === sent.biteDate && now.whatHappened === sent.whatHappened;

// Leaves out the permission and the age, which the server can store differently.
function isSent(animal: Animal, sent: AnimalDraft): boolean {
  const now = draftOf(animal);
  const fields = ['description', 'trainerNotes', 'status', 'imageUrl', 'returned', 'birthDate', 'arrival'] as const;
  return now.species === sent.species.trim() && now.breed === sent.breed.trim() && fields.every((field) => now[field] === sent[field])
    && (!inQuarantine(sent) || isSameBite(now, sent));
}

// What became of an animal that was sent without an answer. Its id is undefined
// when it wasn't added. The parts with requests of their own weren't sent yet.
export async function findOut({ sent, before }: Unanswered, saved: AnimalDraft, groupId: number, animalId?: number) {
  let id = animalId;
  if (before) {
    const others = (await sameName(groupId, sent.name)).filter((animal) => !before.includes(animal.id));
    id = others.find((animal) => isSent(animal, sent))?.id;
    if (id === undefined && others.length > 0) {
      before.push(...others.map((animal) => animal.id)); // the next try adds this one too
      throw new NameTaken(sent.name.trim());
    }
  }
  if (id === undefined) return { animalId: id, saved, noteDue: false };
  const now = draftOf((await animalsApi.getById(groupId, id)).data);
  if (now.imageUrl && now.imageUrl !== saved.imageUrl) await markMainPhoto(groupId, id, now.imageUrl);
  const { tagIds, scriptIds, protocol } = saved;
  // Someone else may have started the quarantine, with a note of their own.
  const noteDue = entersQuarantine(sent, saved) && isSameBite(now, sent);
  return { animalId: id, saved: { ...now, tagIds, scriptIds, protocol }, noteDue };
}

// Adds and takes away scripts on top of what the animal has now, as someone may
// have picked others meanwhile. The API replaces the whole set, and refuses it
// for a script that was deleted.
export async function changeScripts(groupId: number, animalId: number, added: number[], removed: number[]) {
  const [{ data: animal }, { data: scripts }] = await Promise.all([animalsApi.getById(groupId, animalId), scriptsApi.getAll(groupId)]);
  const wanted = new Set([...(animal.scripts ?? []).map(({ id }) => id), ...added]);
  removed.forEach((id) => wanted.delete(id));
  const ids = scripts.map(({ id }) => id).filter((id) => wanted.has(id));
  await scriptsApi.setAnimalScripts(groupId, animalId, ids);
}

const biteNote = ({ biteDate, quarantineEnd, whatHappened }: AnimalDraft) =>
  '🚨 BITE QUARANTINE\n\n' +
  `Quarantine Start: ${formatCalendarDate(biteDate, 'long')}\n` +
  `Quarantine End: ${formatCalendarDate(quarantineEnd || calculateQuarantineEndDateISO(biteDate), 'long')}\n\n` +
  `Incident Details:\n${whatHappened}`;

async function writeNote(groupId: number, animalId: number, content: string, isRetry: boolean) {
  if (isRetry) {
    // Only the answer may have been lost.
    const { data: { comments } } = await animalCommentsApi.getAll(groupId, animalId, { limit: 20, order: 'desc' });
    if (comments.some((comment) => comment.content === content)) return;
  }
  const { data: tags } = await commentTagsApi.getAll(groupId);
  const behavior = tags.find(({ name }) => name.toLowerCase() === 'behavior');
  await animalCommentsApi.create(groupId, animalId, content, undefined, behavior ? [behavior.id] : []);
}

// So that the animal's photos page knows which one is the main photo. The animal
// itself has it already.
async function markMainPhoto(groupId: number, animalId: number, url: string) {
  try {
    const { data: images } = await animalsApi.getImages(groupId, animalId);
    const image = images.find(({ image_url }) => image_url === url);
    if (image && !image.is_profile_picture) await animalsApi.setProfilePicture(groupId, animalId, image.id);
  } catch (error) {
    console.error('Failed to mark the main photo:', error);
  }
}

const without = (ids: number[], others: number[]) => ids.filter((id) => !others.includes(id));

interface Options {
  groupId: number;
  // Undefined for a new one.
  animalId?: number;
  today: string;
  // When the quarantine ended, if this save ends it.
  endedOn?: string;
  // From an earlier try.
  noteDue?: boolean;
}

// Saves what is different from `saved`. It throws when the animal itself can't be
// saved, or an Unanswered when that isn't known. After that, one part that fails doesn't stop the others.
export async function saveAnimal(draft: AnimalDraft, saved: AnimalDraft, { groupId, animalId, today, endedOn, noteDue = false }: Options): Promise<SaveResult> {
  const isNew = animalId === undefined;
  const request = requestOf(draft, saved, today, isNew, endedOn);
  const isChanged = JSON.stringify(request) !== JSON.stringify(requestOf(saved, saved, today, isNew));
  let savedId = animalId ?? 0;
  if (animalId === undefined) {
    const before = (await sameName(groupId, draft.name)).map(({ id }) => id);
    savedId = (await send(() => animalsApi.create(groupId, request), { ...draft, arrival: draft.arrival || today }, before)).data.id;
  } else if (isChanged) {
    await send(() => animalsApi.update(groupId, animalId, request), draft);
  }

  const { tagIds, scriptIds, protocol } = saved;
  let needsNote = noteDue || entersQuarantine(draft, saved);
  let now: AnimalDraft = { ...(inQuarantine(draft) || needsNote ? draft : withoutQuarantine(draft)), tagIds, scriptIds, protocol };
  const failed: SaveResult['failed'] = [];
  const attempt = async (part: Part, work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      console.error(`Failed to save the ${part}:`, error);
      failed.push({ part, why: whyNot(error) });
    }
  };

  if (draft.imageUrl && draft.imageUrl !== saved.imageUrl) await markMainPhoto(groupId, savedId, draft.imageUrl);
  if (without(draft.tagIds, tagIds).length > 0 || without(tagIds, draft.tagIds).length > 0) {
    await attempt('tags', async () => {
      await animalTagsApi.assignToAnimal(groupId, savedId, draft.tagIds);
      now = { ...now, tagIds: draft.tagIds };
    });
  }
  const { file } = draft.protocol ?? {};
  if (file) {
    await attempt('protocol document', async () => {
      const { data: { name, size, url } } = await animalsApi.uploadProtocolDocument(groupId, savedId, file);
      now = { ...now, protocol: { name, size, url } };
    });
  } else if (protocol && !draft.protocol) {
    await attempt('protocol document', async () => {
      await animalsApi.deleteProtocolDocument(groupId, savedId);
      now = { ...now, protocol: null };
    });
  }
  if (needsNote) {
    await attempt('note about the bite', async () => {
      await writeNote(groupId, savedId, biteNote(draft), noteDue);
      needsNote = false;
    });
  }
  const added = without(draft.scriptIds, scriptIds);
  const removed = without(scriptIds, draft.scriptIds);
  if (added.length > 0 || removed.length > 0) {
    await attempt('scripts', async () => {
      await changeScripts(groupId, savedId, added, removed);
      now = { ...now, scriptIds: draft.scriptIds };
    });
  }
  return { animalId: savedId, saved: now, failed, noteDue: needsNote };
}

// "The tags and scripts weren't saved. The connection dropped."
export function whatFailed(failed: SaveResult['failed']): string {
  const parts = new Intl.ListFormat('en-US').format(failed.map(({ part }) => part));
  const isOne = failed.length === 1 && !['tags', 'scripts'].includes(failed[0].part);
  return [`The ${parts} ${isOne ? "wasn't" : "weren't"} saved.`, ...new Set(failed.map(({ why }) => why))].join(' ');
}
