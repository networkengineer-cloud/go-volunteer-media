import React, { Suspense, lazy, useRef, useState } from 'react';
import { useToast } from '../../../hooks/useToast';
import ProtocolViewerErrorBoundary from '../../ProtocolViewerErrorBoundary';
import { FileIcon, PlusIcon } from '../icons';
import type { Protocol } from './draft';
import { extensionOf, fileKind, fileSize } from './files';
import Section from './Section';

// Loaded on opening one, as it is large.
const ProtocolViewer = lazy(() => import('../../ProtocolViewer'));

const MAX_MB = 20;
const ACCEPT = '.pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

interface ProtocolSectionProps {
  protocol: Protocol | null;
  // The one on the server.
  saved: Protocol | null;
  onChange: (protocol: Protocol | null) => void;
}

const ProtocolSection: React.FC<ProtocolSectionProps> = ({ protocol, saved, onChange }) => {
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);

  const pick = (file: File) => {
    if (!['pdf', 'docx'].includes(extensionOf(file.name))) {
      toast.showError('That file type is not supported. Pick a PDF or Word (DOCX) file.');
    } else if (file.size > MAX_MB * 1024 * 1024) {
      toast.showError(`That file is too big. It can be ${MAX_MB} MB at most.`);
    } else {
      onChange({ name: file.name, size: file.size, file });
    }
  };

  return (
    <Section title="Protocol document">
      {protocol ? (
        <div className="nl-animal-form__file">
          <FileIcon />
          <span className="nl-animal-form__file-name">
            <strong>{protocol.name}</strong>
            <span className="nl-card__meta">
              {[fileKind(protocol.name), protocol.size && fileSize(protocol.size)].filter(Boolean).join(', ')}
              {protocol.file && '. Uploads when you save.'}
            </span>
          </span>
          {protocol.url && <button type="button" className="nl-text-button" onClick={() => setOpen(true)}>View</button>}
          <button type="button" className="nl-text-button nl-text-button--danger" onClick={() => onChange(null)}>Remove</button>
        </div>
      ) : (
        <>
          <input
            ref={inputRef}
            type="file"
            hidden
            accept={ACCEPT}
            aria-label="Protocol document"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = ''; // so the same one can be picked again
              if (file) pick(file);
            }}
          />
          <button type="button" className="nl-button" onClick={() => inputRef.current?.click()}>
            <PlusIcon />
            Add a protocol document
          </button>
          <span className="nl-field__hint">
            {saved && `${saved.name} goes when you save. `}PDF or Word, up to {MAX_MB} MB. It uploads when you save.
          </span>
          {saved && <button type="button" className="nl-text-button" onClick={() => onChange(saved)}>Keep {saved.name}</button>}
        </>
      )}
      {open && protocol?.url && (
        <ProtocolViewerErrorBoundary onClose={() => setOpen(false)}>
          <Suspense fallback={<p role="status">Opening the protocol…</p>}>
            <ProtocolViewer documentUrl={protocol.url} documentName={protocol.name} onClose={() => setOpen(false)} />
          </Suspense>
        </ProtocolViewerErrorBoundary>
      )}
    </Section>
  );
};

export default ProtocolSection;
