import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '../../../hooks/useToast';
import BottomSheet from '../BottomSheet';
import ConfirmFooter from '../ConfirmFooter';
import { BackIcon, ForwardIcon } from '../icons';
import Switch from '../Switch';
import { useIsDesktop } from '../useIsDesktop';
import { CropStage, EditTools } from './PhotoEditor';
import { isCropped, isEdited, makePicture, NO_EDITS, ratioName } from './picture';
import type { Area, Edits, Picture } from './picture';
import type { NewPhoto } from './uploads';
import './NewPhotoSheet.css';

const MAX_CAPTION = 500;

interface PickedPhoto {
  id: number;
  file: Blob;
  caption: string;
  edits: Edits;
  // As it will be sent, and the edits that it was made with.
  made?: { picture: Picture; url: string; edits: Edits };
}

interface NewPhotoSheetProps {
  animalName: string;
  files: Blob[];
  // What the switch for the main photo starts as.
  asMain?: boolean;
  // To edit a photo that is there already. That saves a copy.
  copyOf?: { caption: string };
  onUpload: (photos: NewPhoto[]) => void;
  onClose: () => void;
}

// One or more photos before they are uploaded: a caption, the main photo, and
// editing for who wants to. They stay whole otherwise.
const NewPhotoSheet: React.FC<NewPhotoSheetProps> = ({ animalName, files, asMain = false, copyOf, onUpload, onClose }) => {
  const toast = useToast();
  const isDesktop = useIsDesktop();
  const [photos, setPhotos] = useState<PickedPhoto[]>(() =>
    files.map((file, id) => ({ id, file, caption: copyOf?.caption ?? '', edits: NO_EDITS })));
  const [currentId, setCurrentId] = useState(0);
  const [mainId, setMainId] = useState<number | null>(asMain ? 0 : null);
  const [editing, setEditing] = useState(copyOf !== undefined);
  const [resets, setResets] = useState(0);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);

  const index = Math.max(0, photos.findIndex(({ id }) => id === currentId));
  const photo = photos[index] as PickedPhoto | undefined;
  const isEditing = editing && photo !== undefined;

  const change = useCallback((id: number, changes: (photo: PickedPhoto) => Partial<PickedPhoto>) =>
    setPhotos((all) => all.map((p) => (p.id === id ? { ...p, ...changes(p) } : p))), []);

  // Object URLs stay in memory until they are given back.
  const urls = useRef(new Set<string>());
  useEffect(() => {
    const made = urls.current;
    return () => made.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  const drop = useCallback((id: number) => {
    setPhotos((all) => all.filter((p) => p.id !== id));
    setMainId((main) => (main === id ? null : main));
  }, []);
  useEffect(() => {
    if (photos.length === 0) closeRef.current();
  }, [photos.length]);

  // Makes the picture that is shown and sent, again after it was edited.
  const isStale = photo !== undefined && !isEditing && photo.made?.edits !== photo.edits;
  const { id: staleId, file: staleFile, edits: staleEdits } = isStale ? photo : {};
  useEffect(() => {
    if (staleId === undefined || !staleFile || !staleEdits) return;
    let current = true;
    const [id, file, edits] = [staleId, staleFile, staleEdits];
    makePicture(file, edits).then(
      (picture) => {
        if (!current) return;
        const url = URL.createObjectURL(picture.blob);
        urls.current.add(url);
        change(id, () => ({ made: { picture, url, edits } }));
      },
      (error) => {
        if (!current) return;
        console.error('Failed to read the photo:', error);
        toast.showError("That photo can't be opened here. Try saving it as a JPEG first.");
        drop(id);
      },
    );
    return () => {
      current = false;
    };
  }, [staleId, staleFile, staleEdits, change, drop, toast]);

  const shownId = photo?.id; // not always currentId, which may be a dropped one
  const onArea = useCallback((area: Area) => {
    if (shownId !== undefined) change(shownId, ({ edits }) => ({ edits: { ...edits, area } }));
  }, [change, shownId]);

  if (!photo) return null;
  const { edits, made } = photo;
  const several = photos.length > 1;

  const upload = async () => {
    if (busy) return;
    setBusy(true);
    const ready: NewPhoto[] = [];
    let unreadable = 0;
    for (const { id, file, caption, edits, made } of photos) {
      try {
        const picture = made?.edits === edits ? made.picture : await makePicture(file, edits);
        ready.push({ picture, caption: caption.trim(), asMain: id === mainId });
      } catch (error) {
        console.error('Failed to read the photo:', error);
        unreadable += 1;
      }
    }
    if (unreadable > 0) {
      toast.showError(`${unreadable === 1 ? 'One photo' : `${unreadable} photos`} couldn't be opened here. Try saving as a JPEG first.`);
    }
    if (ready.length > 0) onUpload(ready);
    else onClose();
  };

  const wouldLose = several || photos.some((p) => isEdited(p.edits) || p.caption !== (copyOf?.caption ?? ''));
  const close = () => {
    if (busy) return;
    // On phones, the editor is a screen of its own to go back from.
    if (isEditing && !isDesktop) setEditing(false);
    else if (wouldLose) setAsking(true);
    else onClose();
  };
  const reset = () => {
    change(photo.id, () => ({ edits: NO_EDITS }));
    setResets(resets + 1);
    if (isDesktop) setEditing(false); // no Done there
  };
  const show = (id: number) => {
    setCurrentId(id);
    setEditing(false);
  };

  const tools = (
    <EditTools
      edits={edits}
      onChange={(next) => {
        change(photo.id, () => ({ edits: next }));
        setEditing(true);
      }}
    />
  );
  const resetButton = (
    <button type="button" className="nl-text-button nl-photo-sheet__quiet" onClick={reset}>
      Reset
    </button>
  );
  const ratio = made && ratioName(made.picture.width, made.picture.height);
  const stage = isEditing ? (
    <CropStage
      key={`${photo.id} ${edits.turns} ${edits.flipped} ${resets}`}
      source={photo.file}
      edits={edits}
      onArea={onArea}
    />
  ) : (
    // On desktop, editing starts with touching the photo or a tool.
    <div
      className="nl-photo-sheet__preview"
      onPointerDown={isDesktop && made ? () => setEditing(true) : undefined}
      onWheel={isDesktop && made ? () => setEditing(true) : undefined}
    >
      {made ? (
        <div className="nl-photo-sheet__photo">
          <img src={made.url} alt="Your photo" width={made.picture.width} height={made.picture.height} />
          <span className="nl-on-photo">{isCropped(made.edits) ? 'Cropped' : 'Whole photo'}{ratio && `, ${ratio}`}</span>
        </div>
      ) : (
        <p className="nl-field__hint" role="status">Loading…</p>
      )}
    </div>
  );

  const title = copyOf ? `Edit photo · ${animalName}` : `New photo · ${animalName}`;
  if (isEditing && !isDesktop) {
    return (
      <BottomSheet
        isOpen
        onClose={close}
        className="nl-photo-sheet nl-photo-sheet--editing"
        title="Edit photo"
        leading={resetButton}
        action={<button type="button" className="nl-text-button" onClick={() => setEditing(false)}>Done</button>}
        footer={tools}
      >
        {stage}
        <span className="nl-on-photo nl-photo-sheet__tip">Pinch to zoom, drag to move</span>
      </BottomSheet>
    );
  }

  const uploadLabel = several ? `Upload all ${photos.length}` : copyOf ? 'Upload copy' : 'Upload photo';
  const footer = asking ? (
    <ConfirmFooter
      question={several ? `Close without uploading these ${photos.length} photos?` : 'Close without uploading?'}
      cancelLabel="Keep going"
      confirmLabel="Discard"
      onCancel={() => setAsking(false)}
      onConfirm={onClose}
    />
  ) : (
    <>
      <button type="button" className="nl-button nl-button--main" disabled={busy} onClick={upload}>{uploadLabel}</button>
      {isDesktop && <button type="button" className="nl-button nl-button--plain" disabled={busy} onClick={close}>Cancel</button>}
      <p className="nl-photo-sheet__hint">
        {copyOf
          ? 'This adds an edited copy. The photo you started from stays.'
          : `You'll stay on ${animalName}'s photos while ${several ? 'they upload' : 'it uploads'}.`}
      </p>
    </>
  );

  const fields = (
    <>
      {several && (
        <div className="nl-photo-sheet__steps" role="group" aria-label="Photos">
          <button type="button" className="nl-button" aria-label="Previous photo" disabled={index === 0} onClick={() => show(photos[index - 1].id)}>
            <BackIcon />
          </button>
          <span role="status">{index + 1} of {photos.length}</span>
          <button type="button" className="nl-button" aria-label="Next photo" disabled={index === photos.length - 1} onClick={() => show(photos[index + 1].id)}>
            <ForwardIcon />
          </button>
          <button
            type="button"
            className="nl-text-button nl-text-button--danger"
            disabled={busy}
            onClick={() => {
              show((photos[index + 1] ?? photos[index - 1]).id);
              drop(photo.id);
            }}
          >
            Leave out
          </button>
        </div>
      )}
      <label className="nl-field">
        <span className="nl-field__label">Caption <span className="nl-photo-sheet__optional">(optional)</span></span>
        {React.createElement(isDesktop ? 'textarea' : 'input', {
          className: 'nl-field__input',
          rows: isDesktop ? 3 : undefined,
          maxLength: MAX_CAPTION,
          placeholder: 'Lobby walk, loose leash',
          value: photo.caption,
          disabled: busy,
          onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
            const caption = e.target.value;
            change(photo.id, () => ({ caption }));
          },
        })}
      </label>
      <Switch
        label={isDesktop ? 'Use as main photo' : `Use as ${animalName}'s main photo`}
        hint="Shown on cards and the feed"
        checked={mainId === photo.id}
        disabled={busy}
        onChange={(on) => setMainId(on ? photo.id : null)}
      />
      {isDesktop && (
        <div className="nl-photo-sheet__edit">
          <div className="nl-photo-sheet__edit-title">
            <span>Edit photo (optional)</span>
            {(isEdited(edits) || isEditing) && resetButton}
          </div>
          {tools}
          <p className="nl-field__hint">Scroll or pinch on the photo to zoom. Drag to move.</p>
        </div>
      )}
    </>
  );

  if (isDesktop) {
    return (
      <BottomSheet isOpen onClose={close} className="nl-photo-sheet" title={title}>
        <div className="nl-photo-sheet__columns">
          <div className="nl-photo-sheet__stage">{stage}</div>
          <div className="nl-photo-sheet__side">
            {fields}
            <div className="nl-photo-sheet__buttons nl-sheet__footer">{footer}</div>
          </div>
        </div>
      </BottomSheet>
    );
  }
  return (
    <BottomSheet
      isOpen
      onClose={close}
      className="nl-photo-sheet"
      title={title}
      leading={<button type="button" className="nl-text-button nl-photo-sheet__quiet" onClick={close}>Cancel</button>}
      action={<button type="button" className="nl-text-button" disabled={busy || !made} onClick={() => setEditing(true)}>Edit</button>}
      footer={footer}
    >
      {stage}
      <div className="nl-photo-sheet__fields">{fields}</div>
    </BottomSheet>
  );
};

export default NewPhotoSheet;
