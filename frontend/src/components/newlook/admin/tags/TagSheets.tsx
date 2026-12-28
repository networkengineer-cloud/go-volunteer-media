import React, { useRef, useState } from 'react';
import Chip from '../../Chip';
import Field from '../../Field';
import { PlusIcon } from '../../icons';
import ChangeSheet from '../ChangeSheet';
import { useChange } from '../useChange';
import {
  addTag, capitalized, CATEGORIES, deleteTag, editTag, KINDS, savedName, TAG_COLORS, TAG_NAME_MAX,
} from './tags';
import type { AnimalTagCategory, Tag, TagDraft, TagKind } from './tags';

interface TagSheetProps {
  groupId: number;
  kind: TagKind;
  // Undefined for a new one.
  tag?: Tag;
  category?: AnimalTagCategory;
  // All of this kind in the group.
  tags: Tag[];
  onChanged: () => void;
  onDelete: () => void;
  onClose: () => void;
}

// Adds a tag or changes one.
export const TagSheet: React.FC<TagSheetProps> = ({ groupId, kind, tag, category = 'behavior', tags, onChanged, onDelete, onClose }) => {
  const change = useChange(onChanged);
  const nameRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<TagDraft>(() => ({
    name: tag?.name ?? '',
    // One that no other tag has, while there is one.
    color: tag?.color ?? (TAG_COLORS.find(([color]) => !tags.some((other) => other.color.toLowerCase() === color)) ?? TAG_COLORS[0])[0],
    category: tag?.category === 'walker_status' ? 'walker_status' : tag ? 'behavior' : category,
  }));
  const [problem, setProblem] = useState<string>();
  const set = (changes: Partial<TagDraft>) => {
    if (change.busy) return;
    setDraft({ ...draft, ...changes });
    setProblem(undefined);
    change.clear();
  };

  const save = async () => {
    const name = tag?.name === draft.name ? tag.name : savedName(kind, draft.name);
    const taken = tags.some((other) => other.id !== tag?.id && other.name.toLowerCase() === name.toLowerCase());
    const found = !name ? 'Give the tag a name.' : taken ? `There is already a tag called ${name}.` : undefined;
    setProblem(found);
    if (found) {
      nameRef.current?.focus();
      return;
    }
    const next = { ...draft, name };
    const isSaved = await change.run(
      () => (tag ? editTag(groupId, kind, tag.id, next) : addTag(groupId, kind, next)),
      { done: `${capitalized(name)} is ${tag ? 'saved' : 'added'}`, failed: `The tag wasn't ${tag ? 'saved' : 'added'}.` },
    );
    if (isSaved) onClose();
  };

  const color = draft.color.toLowerCase();
  const isOwnColor = !TAG_COLORS.some(([value]) => value === color);
  return (
    <ChangeSheet
      title={tag ? `Edit ${capitalized(tag.name)}` : `Add ${KINDS[kind].one}`}
      save={tag ? ['Save tag', 'Saving…'] : ['Add tag', 'Adding…']}
      change={change}
      onSave={save}
      onClose={onClose}
    >
      <Field id="tag-name" label="Name" required hint={KINDS[kind].example} problem={problem}>
        {(control) => (
          <input
            {...control}
            ref={nameRef}
            type="text"
            autoComplete="off"
            maxLength={TAG_NAME_MAX}
            value={draft.name}
            readOnly={change.busy}
            onChange={(e) => set({ name: e.target.value })}
          />
        )}
      </Field>
      {kind === 'animal' && (
        <fieldset className="nl-field">
          <legend className="nl-field__label">Kind</legend>
          <div className="nl-chips">
            {CATEGORIES.map(([value, label]) => (
              <Chip key={value} type="radio" name="category" checked={draft.category === value} onChange={() => set({ category: value })}>
                {label}
              </Chip>
            ))}
          </div>
          <span className="nl-field__hint">
            {draft.category === 'behavior' ? 'What volunteers should know about the animal.' : 'Who may take the animal out.'}
          </span>
        </fieldset>
      )}
      <fieldset className="nl-field">
        <legend className="nl-field__label">Color</legend>
        <div className="nl-tags__colors">
          {[...TAG_COLORS, ...(isOwnColor ? [[color, 'The color it has']] : [])].map(([value, label]) => (
            <label key={value} className="nl-tags__color" style={{ background: value }}>
              <input type="radio" name="color" aria-label={label} checked={color === value} onChange={() => set({ color: value })} />
            </label>
          ))}
          <label className="nl-tags__color nl-tags__color--other">
            <input
              type="color"
              aria-label="Another color"
              title="Another color"
              value={/^#[0-9a-f]{6}$/.test(color) ? color : TAG_COLORS[0][0]}
              onChange={(e) => set({ color: e.target.value })}
            />
            <PlusIcon />
          </label>
        </div>
      </fieldset>
      {draft.name.trim() && (
        <div className="nl-field">
          <span className="nl-field__label">Looks like</span>
          <span className="nl-tags__preview" style={{ borderColor: draft.color }}>
            <span className="nl-tags__dot" style={{ background: draft.color }} />
            {capitalized(savedName(kind, draft.name))}
          </span>
        </div>
      )}
      {tag && (
        <button type="button" className="nl-text-button nl-text-button--danger nl-tags__delete" disabled={change.busy} onClick={onDelete}>
          Delete this tag
        </button>
      )}
    </ChangeSheet>
  );
};

interface DeleteTagSheetProps {
  groupId: number;
  groupName: string;
  kind: TagKind;
  tag: Tag;
  onChanged: () => void;
  onClose: () => void;
}

export const DeleteTagSheet: React.FC<DeleteTagSheetProps> = ({ groupId, groupName, kind, tag, onChanged, onClose }) => {
  const change = useChange(onChanged);
  const name = capitalized(tag.name);
  const remove = async () => {
    const isDeleted = await change.run(() => deleteTag(groupId, kind, tag.id), { done: `${name} is deleted`, failed: `${name} wasn't deleted.` });
    if (isDeleted) onClose();
  };
  return (
    <ChangeSheet title={`Delete ${name}?`} save={['Delete tag', 'Deleting…']} danger change={change} onSave={remove} onClose={onClose}>
      <p className="nl-sheet-text">
        It comes off {KINDS[kind].onEvery} in {groupName}. You can't undo it.
      </p>
    </ChangeSheet>
  );
};
