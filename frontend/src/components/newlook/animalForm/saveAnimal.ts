import { animalCommentsApi, animalsApi, animalTagsApi, commentTagsApi, scriptsApi } from '../../../api/client';
import { formatCalendarDate } from '../../../utils/dateUtils';
import { whyNot } from '../photos/uploads';
import { entersQuarantine, inQuarantine, requestOf, withoutQuarantine } from './draft';
import type { AnimalDraft } from './draft';

export type Part = 'tags' | 'protocol document' | 'note about the bite' | 'scripts';

export interface SaveResult {
  animalId: number;
  // What is on the server now.
  saved: AnimalDraft;
  failed: { part: Part; why: string }[];
  // The note that still has to be written.
  noteDue?: string;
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

const biteNote = ({ biteDate, whatHappened }: AnimalDraft, end?: string) =>
  '🚨 BITE QUARANTINE\n\n' +
  `Quarantine Start: ${formatCalendarDate(biteDate, 'long')}\n` +
  `Quarantine End: ${formatCalendarDate(end, 'long')}\n\n` +
  `Incident Details:\n${whatHappened}`;

async function writeNote(groupId: number, animalId: number, content: string) {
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
  noteDue?: string;
}

// Saves what is different from `saved`. It throws when the animal itself can't be
// saved. After that, one part that fails doesn't stop the others.
export async function saveAnimal(draft: AnimalDraft, saved: AnimalDraft, { groupId, animalId, today, endedOn, noteDue }: Options): Promise<SaveResult> {
  const isNew = animalId === undefined;
  const request = requestOf(draft, saved, today, isNew, endedOn);
  const isChanged = JSON.stringify(request) !== JSON.stringify(requestOf(saved, saved, today, isNew));
  let id = animalId;
  if (id === undefined) id = (await animalsApi.create(groupId, request)).data.id;
  else if (isChanged) await animalsApi.update(groupId, id, request);
  const savedId = id;

  const { tagIds, scriptIds, protocol } = saved;
  let now: AnimalDraft = { ...(inQuarantine(draft) ? draft : withoutQuarantine(draft)), tagIds, scriptIds, protocol };
  let note = entersQuarantine(draft, saved) ? biteNote(draft, request.quarantine_end_date) : noteDue;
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
  if (note) {
    const content = note;
    await attempt('note about the bite', async () => {
      await writeNote(groupId, savedId, content);
      note = undefined;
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
  return { animalId: savedId, saved: now, failed, noteDue: note };
}

// "The tags and scripts weren't saved. The connection dropped."
export function whatFailed(failed: SaveResult['failed']): string {
  const parts = new Intl.ListFormat('en-US').format(failed.map(({ part }) => part));
  const isOne = failed.length === 1 && !['tags', 'scripts'].includes(failed[0].part);
  return [`The ${parts} ${isOne ? "wasn't" : "weren't"} saved.`, ...new Set(failed.map(({ why }) => why))].join(' ');
}
