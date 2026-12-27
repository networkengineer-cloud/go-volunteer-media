import React, { useState } from 'react';
import type { GroupMember, UserSkillTag } from '../../../api/client';
import BottomSheet from '../BottomSheet';
import Chip from '../Chip';
import { matchesMember } from './filters';
import type { MemberFilters } from './filters';

interface MemberFilterSheetProps {
  filters: MemberFilters;
  members: GroupMember[];
  tags: UserSkillTag[];
  onApply: (filters: MemberFilters) => void;
  onClose: () => void;
}

const MemberFilterSheet: React.FC<MemberFilterSheetProps> = ({ filters, members, tags, onApply, onClose }) => {
  const [draft, setDraft] = useState(filters);
  const count = members.filter((member) => matchesMember(member, draft)).length;
  const toggle = (id: number) =>
    setDraft({ ...draft, tags: draft.tags.includes(id) ? draft.tags.filter((other) => other !== id) : [...draft.tags, id] });

  return (
    <BottomSheet
      isOpen
      onClose={onClose}
      title="Filter the members"
      action={
        <button
          type="button"
          className="nl-text-button"
          disabled={!draft.admins && draft.tags.length === 0}
          onClick={() => setDraft({ ...draft, admins: false, tags: [] })}
        >
          Clear all
        </button>
      }
      footer={
        <button type="button" className="nl-button nl-button--main" onClick={() => onApply(draft)}>
          Show {count} {count === 1 ? 'member' : 'members'}
        </button>
      }
    >
      <div className="nl-fields">
        <fieldset className="nl-field">
          <legend className="nl-field__label">Role</legend>
          <div className="nl-chips">
            <Chip type="radio" name="role" checked={!draft.admins} onChange={() => setDraft({ ...draft, admins: false })}>Everyone</Chip>
            <Chip type="radio" name="role" checked={draft.admins} onChange={() => setDraft({ ...draft, admins: true })}>Admins</Chip>
          </div>
        </fieldset>
        {tags.length > 0 && (
          <fieldset className="nl-field">
            <legend className="nl-field__label">Tags</legend>
            <div className="nl-chips">
              {tags.map(({ id, name }) => (
                <Chip key={id} type="checkbox" name="tags" checked={draft.tags.includes(id)} onChange={() => toggle(id)}>{name}</Chip>
              ))}
            </div>
          </fieldset>
        )}
      </div>
    </BottomSheet>
  );
};

export default MemberFilterSheet;
