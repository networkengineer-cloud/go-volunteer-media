import React, { useCallback, useState } from 'react';
import BottomSheet from '../BottomSheet';
import ConfirmFooter from '../ConfirmFooter';
import { useIsDesktop } from '../useIsDesktop';
import { CropStage, EditTools } from './PhotoEditor';
import { isSameEdit, NO_EDITS } from './picture';
import type { Area, Edits } from './picture';
import './NewPhotoSheet.css';

interface EditPhotoSheetProps {
  // The original, and what was done to it before.
  file: Blob;
  edits: Edits;
  // Whether it worked. It stays open if not, to try again.
  onDone: (edits: Edits) => Promise<boolean>;
  onClose: () => void;
}

// Only the editor of NewPhotoSheet, for a photo that a form has picked.
const EditPhotoSheet: React.FC<EditPhotoSheetProps> = ({ file, edits: before, onDone, onClose }) => {
  const isDesktop = useIsDesktop();
  const [edits, setEdits] = useState(before);
  const [resets, setResets] = useState(0);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  // The stage starts over when the picture turns, flips or is reset. Until it
  // shows that, it isn't known what stays of the photo.
  const stageKey = `${edits.turns} ${edits.flipped} ${resets}`;
  const [readyKey, setReadyKey] = useState<string | null>(null);
  const isReady = readyKey === stageKey;
  const onArea = useCallback((area: Area) => {
    setEdits((now) => ({ ...now, area }));
    setReadyKey(stageKey);
  }, [stageKey]);

  const isChanged = !isSameEdit(edits, before);
  const close = () => {
    if (busy) return;
    if (isChanged) setAsking(true);
    else onClose();
  };
  const done = async () => {
    if (busy || !isReady) return;
    if (!isChanged) {
      onClose();
      return;
    }
    setBusy(true);
    if (await onDone(edits)) onClose();
    else setBusy(false);
  };

  const stage = <CropStage key={stageKey} source={file} edits={edits} onArea={onArea} />;
  const tools = (
    <fieldset className="nl-photo-sheet__tools" disabled={busy}>
      <EditTools edits={edits} onChange={setEdits} />
      {/* Always there: on phones, the stage would change its size with it, and the crop with that. */}
      <button
        type="button"
        className="nl-text-button nl-photo-sheet__quiet"
        onClick={() => {
          setEdits(NO_EDITS);
          setResets(resets + 1);
        }}
      >
        Reset
      </button>
    </fieldset>
  );
  const question = (
    <ConfirmFooter
      question="Close without keeping your edits?"
      cancelLabel="Keep going"
      confirmLabel="Discard"
      onCancel={() => setAsking(false)}
      onConfirm={onClose}
    />
  );

  if (!isDesktop) {
    return (
      <BottomSheet
        isOpen
        onClose={close}
        className="nl-photo-sheet nl-photo-sheet--editing"
        title="Edit photo"
        leading={<button type="button" className="nl-text-button nl-photo-sheet__quiet" disabled={busy} onClick={close}>Cancel</button>}
        action={!asking && (
          <button type="button" className="nl-text-button" disabled={busy || !isReady} onClick={done}>{busy ? 'Saving…' : 'Done'}</button>
        )}
        // The question takes the place of the tools, and as much room.
        footer={<div className={`nl-photo-sheet__swap ${asking ? 'nl-photo-sheet__swap--asking' : ''}`}>{tools}{asking && question}</div>}
      >
        {stage}
        <span className="nl-on-photo nl-photo-sheet__tip">Pinch to zoom, drag to move</span>
      </BottomSheet>
    );
  }
  return (
    <BottomSheet isOpen onClose={close} className="nl-photo-sheet" title="Edit photo">
      <div className="nl-photo-sheet__columns">
        <div className="nl-photo-sheet__stage">{stage}</div>
        <div className="nl-photo-sheet__side">
          {tools}
          <p className="nl-field__hint">Scroll or pinch on the photo to zoom. Drag to move.</p>
          <div className="nl-photo-sheet__buttons nl-sheet__footer">
            {asking ? question : (
              <>
                <button type="button" className="nl-button nl-button--main" disabled={busy || !isReady} onClick={done}>{busy ? 'Saving…' : 'Done'}</button>
                <button type="button" className="nl-button nl-button--plain" disabled={busy} onClick={close}>Cancel</button>
              </>
            )}
          </div>
        </div>
      </div>
    </BottomSheet>
  );
};

export default EditPhotoSheet;
