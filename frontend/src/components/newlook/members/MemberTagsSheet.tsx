import React, { useState } from 'react';
import axios from 'axios';
import { Link } from 'react-router-dom';
import { groupsApi } from '../../../api/client';
import type { GroupMember, UserSkillTag } from '../../../api/client';
import { useToast } from '../../../hooks/useToast';
import { memberTagsPath } from '../../../utils/groupView';
import BottomSheet from '../BottomSheet';
import ConfirmFooter from '../ConfirmFooter';
import { CheckIcon } from '../icons';
import Notice from '../Notice';
import { whyNot } from '../photos/uploads';
import { useIsOpen } from '../useIsOpen';

interface MemberTagsSheetProps {
  groupId: number;
  member: GroupMember;
  name: string;
  // The group's.
  tags: UserSkillTag[];
  onSaved: () => void;
  onClose: () => void;
}

const MemberTagsSheet: React.FC<MemberTagsSheetProps> = ({ groupId, member, name, tags, onSaved, onClose }) => {
  const toast = useToast();
  const isOpen = useIsOpen();
  const [before] = useState(() => member.skill_tags.map(({ id }) => id));
  const [ticked, setTicked] = useState(before);
  // Those that were ticked or unticked here, which the others leave to someone else.
  const [touched, setTouched] = useState<number[]>([]);
  const [saving, setSaving] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [failure, setFailure] = useState<{ title: string; reason: string } | null>(null);
  const [mayBeSaved, setMayBeSaved] = useState(false);
  const isChanged = mayBeSaved || ticked.length !== before.length || ticked.some((id) => !before.includes(id));

  const close = () => {
    if (saving) return;
    if (isChanged) setLeaving(true);
    else onClose();
  };

  const toggle = (id: number) => {
    if (saving) return;
    setTicked(ticked.includes(id) ? ticked.filter((other) => other !== id) : [...ticked, id]);
    if (!touched.includes(id)) setTouched([...touched, id]);
  };

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setFailure(null);
    try {
      // The server replaces them all, so what was ticked here goes on top of
      // what someone else may have changed since the list was loaded.
      const [{ data: members }, { data: tagsNow }] = await Promise.all([
        groupsApi.getMembers(groupId),
        groupsApi.getUserSkillTags(groupId),
      ]);
      const now = members.find(({ user_id }) => user_id === member.user_id)?.skill_tags.map(({ id }) => id) ?? before;
      // One that is back as it was is no change, unless a lost answer made it one.
      const mine = touched.filter((id) => mayBeSaved || ticked.includes(id) !== before.includes(id));
      const kept = now.filter((id) => !mine.includes(id));
      const chosen = ticked.filter((id) => mine.includes(id));
      const exists = (id: number) => (tagsNow ?? []).some((tag) => tag.id === id);
      await groupsApi.assignUserSkillTags(groupId, member.user_id, [...kept, ...chosen].filter(exists));
      toast.showSuccess(`${name}'s tags are saved`);
      onSaved();
      if (isOpen.current) onClose();
    } catch (error) {
      console.error('Failed to save the tags:', error);
      const isUnknown = axios.isAxiosError(error) && !error.response;
      const title = isUnknown ? 'The tags may not be saved.' : "The tags weren't saved.";
      const reason = `${whyNot(error)} Please try again.`;
      if (isUnknown) onSaved();
      if (!isOpen.current) {
        toast.showError(`${name}: ${title} ${reason}`);
        return;
      }
      setSaving(false);
      if (isUnknown) setMayBeSaved(true);
      setFailure({ title, reason });
    }
  };

  return (
    <BottomSheet
      isOpen
      onClose={close}
      title={`Tags for ${name}`}
      action={<button type="button" className="nl-text-button" disabled={saving} onClick={close}>Cancel</button>}
      footer={leaving ? (
        <ConfirmFooter
          question="Close without saving the tags?"
          confirmLabel="Close"
          cancelLabel="Keep editing"
          onConfirm={onClose}
          onCancel={() => setLeaving(false)}
        />
      ) : tags.length > 0 && (
        <>
          {failure && <Notice tone="danger" title={failure.title} role="alert"><p>{failure.reason}</p></Notice>}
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
              onChange={() => toggle(id)}
            />
            <span className="nl-members__dot" style={{ background: color }} />
            {tag}
            <CheckIcon />
          </label>
        ))}
      </div>
      {tags.length > 0 && <p className="nl-field__hint">Tags help admins plan shifts. Everyone in the group can see them.</p>}
      <Link
        to={memberTagsPath(groupId)}
        className="nl-text-button"
        onClick={(e) => {
          if (!isChanged && !saving) return;
          e.preventDefault();
          close();
        }}
      >
        Manage member tags
      </Link>
    </BottomSheet>
  );
};

export default MemberTagsSheet;
