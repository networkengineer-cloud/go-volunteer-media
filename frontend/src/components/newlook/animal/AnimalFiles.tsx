import React, { Suspense, lazy, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Animal, Script } from '../../../api/client';
import ManageScriptsModal from '../../ManageScriptsModal';
import Modal from '../../Modal';
import ProtocolViewerErrorBoundary from '../../ProtocolViewerErrorBoundary';
import { ScriptViewer } from '../../ScriptsList';

// Loaded on opening one, as it is large.
const ProtocolViewer = lazy(() => import('../../ProtocolViewer'));

interface AnimalFilesProps {
  groupId: number;
  animal: Animal;
  // May pick the animal's scripts.
  canManage: boolean;
  onChanged: (animal: Animal) => void;
}

const FileRow: React.FC<{ name: string; about?: string; kind?: string; onOpen: () => void }> = ({ name, about, kind, onOpen }) => (
  <li>
    <button type="button" className="nl-file" onClick={onOpen}>
      <span className="nl-file__name">
        {name}
        {about && <span className="nl-card__meta">{about}</span>}
      </span>
      <span className="nl-card__meta nl-file__kind">{kind} <span aria-hidden="true">›</span></span>
    </button>
  </li>
);

// The animal's own protocol document and the group's scripts for it.
const AnimalFiles: React.FC<AnimalFilesProps> = ({ groupId, animal, canManage, onChanged }) => {
  const [protocolOpen, setProtocolOpen] = useState(false);
  const [script, setScript] = useState<Script | null>(null);
  const [managing, setManaging] = useState(false);
  const { protocol_document_url: url, protocol_document_name: name } = animal;
  const scripts = animal.scripts ?? [];
  const extension = name?.match(/\.(\w+)$/)?.[1].toUpperCase();

  return (
    <>
      {url || scripts.length > 0 ? (
        <ul className="nl-files">
          {url && <FileRow name={name || 'Protocol'} kind={extension} onOpen={() => setProtocolOpen(true)} />}
          {scripts.map((s) => (
            <FileRow key={s.id} name={s.title} about={s.description} onOpen={() => setScript(s)} />
          ))}
        </ul>
      ) : (
        <p className="nl-animal__text">No scripts for {animal.name} yet.</p>
      )}
      {canManage && (
        <button type="button" className="nl-text-button" onClick={() => setManaging(true)}>
          Choose scripts
        </button>
      )}

      {url && protocolOpen && (
        <ProtocolViewerErrorBoundary onClose={() => setProtocolOpen(false)}>
          <Suspense fallback={<p role="status">Opening the protocol…</p>}>
            {/* In the column that stays beside the notes, the top bar would cover it. */}
            {createPortal(
              <ProtocolViewer documentUrl={url} documentName={name} onClose={() => setProtocolOpen(false)} />,
              document.body,
            )}
          </Suspense>
        </ProtocolViewerErrorBoundary>
      )}
      <Modal isOpen={script !== null} onClose={() => setScript(null)} title={script?.title ?? ''} size="large">
        {script && <ScriptViewer script={script} />}
      </Modal>
      {managing && (
        <ManageScriptsModal groupId={groupId} animal={animal} onSaved={onChanged} onClose={() => setManaging(false)} />
      )}
    </>
  );
};

export default AnimalFiles;
