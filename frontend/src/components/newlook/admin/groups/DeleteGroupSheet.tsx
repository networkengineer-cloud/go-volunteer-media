import React from 'react';
import { groupsApi } from '../../../../api/client';
import ChangeSheet from '../ChangeSheet';
import { useChange } from '../useChange';
import type { GroupRow } from './groups';
import { animalsOf, membersOf } from './groups';

interface DeleteGroupSheetProps {
  group: GroupRow;
  onChanged: () => void;
  onDeleted: () => void;
  onClose: () => void;
}

const DeleteGroupSheet: React.FC<DeleteGroupSheetProps> = ({ group: { id, name, stats }, onChanged, onDeleted, onClose }) => {
  const change = useChange(onChanged);
  const remove = async () => {
    const isDeleted = await change.run(() => groupsApi.delete(id), { done: `${name} is deleted`, failed: `${name} wasn't deleted.` });
    if (!isDeleted) return;
    onClose();
    onDeleted();
  };
  return (
    <ChangeSheet title={`Delete ${name}?`} save={[`Delete ${name}`, 'Deleting…']} danger change={change} onSave={remove} onClose={onClose}>
      <p className="nl-sheet-text">
        {stats && `${name} has ${membersOf(stats)} and ${animalsOf(stats)}. `}
        Its members can't open its animals, notes, shifts and files after this. They keep their accounts.
      </p>
      <p className="nl-sheet-text">You can't undo it.</p>
    </ChangeSheet>
  );
};

export default DeleteGroupSheet;
