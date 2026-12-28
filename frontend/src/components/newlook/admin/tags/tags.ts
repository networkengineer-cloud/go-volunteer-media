import { animalTagsApi, commentTagsApi, groupsApi } from '../../../../api/client';

export type TagKind = 'animal' | 'note' | 'member';
export type AnimalTagCategory = 'behavior' | 'walker_status';

export interface Tag {
  id: number;
  name: string;
  color: string;
  // Only a tag for animals has one.
  category?: string;
  // One that notes get by themselves, which can't be deleted.
  is_system?: boolean;
}

export interface TagDraft {
  name: string;
  color: string;
  category: AnimalTagCategory;
}

export const TAG_NAME_MAX = 50;

export const KINDS: Record<TagKind, { tab: string; one: string; example: string; onEvery: string }> = {
  animal: { tab: 'Animals', one: 'an animal tag', example: 'Short words, like jumpy or staff only.', onEvery: 'every animal that has it' },
  note: { tab: 'Notes', one: 'a note tag', example: 'Short words, like training or adoption.', onEvery: 'every note that has it' },
  member: { tab: 'Members', one: 'a member tag', example: 'Short words, like experienced or dog walker.', onEvery: 'every member who has it' },
};

export const CATEGORIES: [AnimalTagCategory, string][] = [['behavior', 'Behavior'], ['walker_status', 'Walker level']];

export const TAG_COLORS: [string, string][] = [
  ['#f87171', 'Red'], ['#fb923c', 'Orange'], ['#fbbf24', 'Yellow'], ['#34d399', 'Teal'],
  ['#22c55e', 'Green'], ['#60a5fa', 'Blue'], ['#a78bfa', 'Purple'], ['#f472b6', 'Pink'],
];

// Most are saved in lower case.
export const capitalized = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

// As it is saved. Notes find their own tags by name, so those keep theirs.
export const savedName = (kind: TagKind, name: string) => (kind === 'note' ? name.trim() : name.trim().toLowerCase());

export async function loadTags(groupId: number): Promise<Record<TagKind, Tag[]>> {
  const [animal, note, member] = await Promise.all([
    animalTagsApi.getAll(groupId), commentTagsApi.getAll(groupId), groupsApi.getUserSkillTags(groupId),
  ]);
  const byName = (tags: Tag[] | null) => [...(tags ?? [])].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return { animal: byName(animal.data), note: byName(note.data), member: byName(member.data) };
}

export function addTag(groupId: number, kind: TagKind, { name, color, category }: TagDraft): Promise<unknown> {
  if (kind === 'animal') return animalTagsApi.create(groupId, { name, color, category });
  if (kind === 'note') return commentTagsApi.create(groupId, name, color);
  return groupsApi.createUserSkillTag(groupId, name, color);
}

// The API can't change a note's tag.
export const canEdit = (kind: TagKind) => kind !== 'note';

export function editTag(groupId: number, kind: TagKind, id: number, { name, color, category }: TagDraft): Promise<unknown> {
  if (kind === 'animal') return animalTagsApi.update(groupId, id, { name, color, category });
  return groupsApi.updateUserSkillTag(groupId, id, name, color);
}

export function deleteTag(groupId: number, kind: TagKind, id: number): Promise<unknown> {
  if (kind === 'animal') return animalTagsApi.delete(groupId, id);
  if (kind === 'note') return commentTagsApi.delete(groupId, id);
  return groupsApi.deleteUserSkillTag(groupId, id);
}
