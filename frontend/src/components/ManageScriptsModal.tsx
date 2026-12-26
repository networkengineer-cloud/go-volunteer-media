import React, { useEffect, useState } from 'react';
import { animalsApi, scriptsApi } from '../api/client';
import type { Animal, Script } from '../api/client';
import { useToast } from '../hooks/useToast';
import Modal from './Modal';
import './ScriptsList.css';

interface ManageScriptsModalProps {
  groupId: number;
  animal: Animal;
  onSaved: (animal: Animal) => void;
  onClose: () => void;
}

// Picks which of the group's scripts belong to an animal.
const ManageScriptsModal: React.FC<ManageScriptsModalProps> = ({ groupId, animal, onSaved, onClose }) => {
  const toast = useToast();
  const [groupScripts, setGroupScripts] = useState<Script[] | null>(null);
  const [selectedIds, setSelectedIds] = useState(() => new Set((animal.scripts ?? []).map((s) => s.id)));
  const [filter, setFilter] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let current = true;
    scriptsApi
      .getAll(groupId)
      .then(({ data }) => current && setGroupScripts(data))
      .catch(() => {
        if (!current) return;
        toast.showError('Failed to load group scripts');
        onClose();
      });
    return () => {
      current = false;
    };
    // Once, on opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId]);

  if (!groupScripts) return null;

  const wanted = filter.trim().toLowerCase();
  const shown = groupScripts.filter((s) => `${s.title}\n${s.description ?? ''}`.toLowerCase().includes(wanted));

  const save = async () => {
    setSaving(true);
    try {
      await scriptsApi.setAnimalScripts(groupId, animal.id, Array.from(selectedIds));
      onSaved((await animalsApi.getById(groupId, animal.id)).data);
      toast.showSuccess('Protocol scripts updated');
      onClose();
    } catch {
      toast.showError('Failed to update scripts. Please try again.');
      setSaving(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} title="Manage Scripts" size="medium">
      {groupScripts.length > 0 ? (
        <>
          <div style={{ marginBottom: '1rem' }}>
            <span className="manage-scripts-count">
              {selectedIds.size} of {groupScripts.length} selected
            </span>
          </div>
          <div className="manage-scripts-search" style={{ marginBottom: '1rem' }}>
            <input
              type="search"
              className="manage-scripts-search-input"
              placeholder="Filter scripts…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              aria-label="Filter scripts by name"
            />
          </div>
        </>
      ) : (
        <p style={{ color: 'var(--text-secondary)' }}>
          No scripts available in this group. Upload scripts from the Scripts tab first.
        </p>
      )}
      {groupScripts.length > 0 && shown.length === 0 && (
        <p style={{ color: 'var(--text-secondary)', padding: '0.5rem 0' }}>
          No scripts match &ldquo;{filter}&rdquo;.
        </p>
      )}
      {shown.length > 0 && (
        <fieldset style={{ border: 'none', padding: 0, margin: 0 }}>
          <legend style={{ fontWeight: 600, marginBottom: '0.75rem', fontSize: '0.9375rem' }}>
            Select scripts to assign:
          </legend>
          {shown.map((script) => (
            <label
              key={script.id}
              style={{
                display: 'flex', alignItems: 'flex-start', gap: '0.75rem',
                padding: '0.625rem 0', cursor: 'pointer',
                borderBottom: '1px solid var(--border-color)',
              }}
            >
              <input
                type="checkbox"
                checked={selectedIds.has(script.id)}
                onChange={(e) => {
                  const next = new Set(selectedIds);
                  if (e.target.checked) next.add(script.id);
                  else next.delete(script.id);
                  setSelectedIds(next);
                }}
                style={{ marginTop: '2px', flexShrink: 0 }}
              />
              <div>
                <div style={{ fontWeight: 500 }}>{script.title}</div>
                {script.description && (
                  <div style={{ fontSize: '0.875rem', color: 'var(--text-secondary)' }}>
                    {script.description}
                  </div>
                )}
              </div>
            </label>
          ))}
        </fieldset>
      )}
      <div className="modal__actions">
        <button className="btn-secondary" onClick={onClose} disabled={saving}>
          Cancel
        </button>
        <button className="btn-primary" disabled={saving || groupScripts.length === 0} onClick={save}>
          {saving ? 'Saving…' : 'Save Changes'}
        </button>
      </div>
    </Modal>
  );
};

export default ManageScriptsModal;
