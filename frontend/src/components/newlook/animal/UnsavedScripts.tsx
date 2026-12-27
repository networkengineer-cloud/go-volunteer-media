import React, { useState } from 'react';
import { animalsApi } from '../../../api/client';
import type { Animal } from '../../../api/client';
import { useToast } from '../../../hooks/useToast';
import { changeScripts } from '../animalForm/saveAnimal';
import { CloseIcon, WarningIcon } from '../icons';
import { whyNot } from '../photos/uploads';
import { useIsOpen } from '../useIsOpen';

interface UnsavedScriptsProps {
  groupId: number;
  animal: Animal;
  scriptIds: number[];
  onChanged: (animal: Animal) => void;
  onClose: () => void;
}

// After adding an animal whose scripts didn't go through. The animal is fine.
const UnsavedScripts: React.FC<UnsavedScriptsProps> = ({ groupId, animal, scriptIds, onChanged, onClose }) => {
  const toast = useToast();
  const isOpen = useIsOpen();
  const [saving, setSaving] = useState(false);

  // Someone may have chosen them here meanwhile.
  const missing = scriptIds.filter((id) => !animal.scripts?.some((script) => script.id === id));
  if (missing.length === 0) return null;

  const save = async () => {
    setSaving(true);
    try {
      await changeScripts(groupId, animal.id, missing, []);
      const { data } = await animalsApi.getById(groupId, animal.id);
      toast.showSuccess('Scripts saved');
      if (!isOpen.current) return;
      onChanged(data);
      onClose();
    } catch (error) {
      console.error('Failed to save the scripts:', error);
      toast.showError(`The scripts weren't saved. ${whyNot(error)}`);
      setSaving(false);
    }
  };

  return (
    <div className="nl-card nl-animal__unsaved">
      <WarningIcon />
      <span role="status">{animal.name} is added, but the scripts you chose weren't saved.</span>
      <button type="button" className="nl-saved__close" aria-label="Close" disabled={saving} onClick={onClose}><CloseIcon /></button>
      <button type="button" className="nl-button" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Try again'}</button>
    </div>
  );
};

export default UnsavedScripts;
