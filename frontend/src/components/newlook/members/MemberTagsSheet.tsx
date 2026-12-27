import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { groupsApi } from '../../../api/client';
import type { GroupMember, UserSkillTag } from '../../../api/client';
import { useToast } from '../../../hooks/useToast';
import { formatDisplayName } from '../../../utils/formatName';
import { memberTagsPath } from '../../../utils/groupView';
import BottomSheet from '../BottomSheet';
import { CheckIcon } from '../icons';
import Notice from '../Notice';
import { whyNot } from '../photos/uploads';
import { useIsOpen } from '../useIsOpen';

interface MemberTagsSheetProps {
  groupId: number;
  member: GroupMember;
  // The group's.
  tags: UserSkillTag[];
  onSaved: () => void;
  onClose: () => void;
}

const MemberTagsSheet: React.FC<MemberTagsSheetProps> = ({ groupId, member, tags, onSaved, onClose }) => {
  const toast = useToast();
  const isOpen = useIsOpen();
  const [before] = useState(() => member.skill_tags.map(({ id }) => id));
  const [ticked, setTicked] = useState(before);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const name = formatDisplayName(member);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setFailure(null);
    try {
      // The server replaces them all, so what was ticked here goes on top of
      // the tags someone else may have given since the list was loaded.
      const { data: members } = await groupsApi.getMembers(groupId);
      const now = members.find(({ user_id }) => user_id === member.user_id)?.skill_tags.map(({ id }) => id) ?? before;
      const kept = now.filter((id) => ticked.includes(id) || !before.includes(id));
      const added = ticked.filter((id) => !before.includes(id) && !now.includes(id));
      await groupsApi.assignUserSkillTags(groupId, member.user_id, [...kept, ...added]);
      toast.showSuccess(`${name}'s tags are saved`);
      if (!isOpen.current) return;
      onSaved();
      onClose();
    } catch (error) {
      console.error('Failed to save the tags:', error);
      if (!isOpen.current) {
        toast.showError(`${name}'s tags weren't saved. ${whyNot(error)}`);
        return;
      }
      setSaving(false);
      setFailure(whyNot(error));
    }
  };

  return (
    <BottomSheet
      isOpen
      onClose={() => !saving && onClose()}
      title={`Tags for ${name}`}
      action={<button type="button" className="nl-text-button" disabled={saving} onClick={onClose}>Cancel</button>}
      footer={tags.length > 0 && (
        <>
          {failure && <Notice tone="danger" title="The tags weren't saved." role="alert"><p>{failure} Please try again.</p></Notice>}
          <button type="button" className="nl-button nl-button--main nl-members__save" aria-disabled={saving || undefined} onClick={save}>
            {saving ? 'Saving…' : 'Save tags'}
          </button>
        </>
      )}
    >
      {tags.length === 0 && <p className="nl-sheet-text">This group has no member tags yet.</p>}
      <div className="nl-members__choices" role="group" aria-label="Tags">
        {tags.map(({ id, name: tag, color }) => (
          <label key={id} className="nl-members__choice">
            <input
              type="checkbox"
              checked={ticked.includes(id)}
              onChange={() => !saving && setTicked(ticked.includes(id) ? ticked.filter((other) => other !== id) : [...ticked, id])}
            />
            <span className="nl-members__dot" style={{ background: color }} />
            {tag}
            <CheckIcon />
          </label>
        ))}
      </div>
      {tags.length > 0 && <p className="nl-field__hint">Tags help admins plan shifts. Everyone in the group can see them.</p>}
      <Link to={memberTagsPath(groupId)} className="nl-text-button">Manage member tags</Link>
    </BottomSheet>
  );
};

export default MemberTagsSheet;
