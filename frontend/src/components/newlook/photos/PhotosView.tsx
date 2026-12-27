import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { animalCommentsApi, animalsApi } from '../../../api/client';
import type { Animal, AnimalImage, AnimalVideo, Author, Group } from '../../../api/client';
import { useAuth } from '../../../hooks/useAuth';
import { useConfirmDialog } from '../../../hooks/useConfirmDialog';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { useToast } from '../../../hooks/useToast';
import { formatDisplayName } from '../../../utils/formatName';
import { todayInZone } from '../../../utils/shelterTime';
import ConfirmDialog from '../../ConfirmDialog';
import VideoUpload from '../../VideoUpload';
import AnimalTabs from '../animal/AnimalTabs';
import { animalFacts } from '../animal/facts';
import BottomSheet from '../BottomSheet';
import ConfirmFooter from '../ConfirmFooter';
import { CameraIcon } from '../icons';
import { dayWritten } from '../noteTime';
import { StatusPill } from '../Pills';
import { problemOf } from '../problemOf';
import { useIsDesktop } from '../useIsDesktop';
import { useLoad } from '../useLoad';
import NewPhotoSheet from './NewPhotoSheet';
import PhotoTiles from './PhotoTiles';
import type { Tile } from './PhotoTiles';
import PhotoViewer from './PhotoViewer';
import type { ViewerItem } from './PhotoViewer';
import { addUploads, removeUploads, retryUploads, useUploads } from './uploads';
import type { NewPhoto } from './uploads';
import UploadStatus from './UploadStatus';
import { usePhotoDrop } from './usePhotoDrop';
import './Photos.css';

const MAX_AT_ONCE = 20;
const isVideo = (file: File) => file.type.startsWith('video/') || /\.(mp4|mov)$/i.test(file.name);
const photoKey = (id: number) => `photo-${id}`;
const videoKey = (id: number) => `video-${id}`;

interface PhotosViewProps {
  groupId: number;
  animal: Animal;
  group: Group | null;
  onAnimalChanged: (animal: Animal) => void;
}

// All photos and videos of an animal, and where new ones are added.
const PhotosView: React.FC<PhotosViewProps> = ({ groupId, animal, group, onAnimalChanged }) => {
  const { user, isAdmin } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const { state } = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const timeZone = useShelterTimeZone();
  const isDesktop = useIsDesktop();
  const { confirmDialog, openConfirmDialog, closeConfirmDialog } = useConfirmDialog();
  const publicId = user?.public_id;

  const [picked, setPicked] = useState<{ files: Blob[]; asMain?: boolean; copyOf?: { caption: string } } | null>(null);
  const [video, setVideo] = useState<File | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const forMain = useRef(false);

  const all = useUploads(publicId);
  const uploads = useMemo(() => all.filter((u) => u.animalId === animal.id && u.groupId === groupId), [all, animal.id, groupId]);
  const done = uploads.filter(({ status }) => status === 'done');

  // Loads again when one is added or changed.
  const [changes, setChanges] = useState(0);
  const version = [changes, ...done.map(({ image }) => image!.id)].join();
  const animalId = animal.id;
  const { data: media, failed } = useLoad(
    useCallback(async () => (await animalsApi.getMedia(groupId, animalId)).data, [groupId, animalId]), version);
  const { data: noteCount } = useLoad(
    useCallback(async () => (await animalCommentsApi.getAll(groupId, animalId, { limit: 1 })).data.total, [groupId, animalId]), 0);
  const { data: deleted } = useLoad(
    useCallback(async () => {
      if (!isAdmin) return [];
      return ((await animalsApi.getDeletedImages(groupId)).data.data ?? []).filter((image) => image.animal_id === animalId);
    }, [isAdmin, groupId, animalId]), changes);
  useEffect(() => {
    if (version === '0') return;
    // Its main photo may be another one.
    let current = true;
    animalsApi
      .getById(groupId, animalId)
      .then(({ data }) => current && onAnimalChanged(data))
      .catch((error) => console.error('Failed to load the animal again:', error));
    return () => {
      current = false;
    };
  }, [version, groupId, animalId, onAnimalChanged]);

  // --- What there is to see, the newest first ---

  const describe = (what: string, { caption, user: author, created_at }: { caption: string; user?: Author; created_at: string }) =>
    caption || `${what} of ${animal.name}${author ? ` by ${formatDisplayName(author)}` : ''}, ${dayWritten(created_at, timeZone)}`;

  // The list doesn't have the ones that were added since it was loaded.
  const added = done.map(({ image }) => image!).filter(({ id }) => !media?.images.some((image) => image.id === id));
  const newIds = new Set(done.map(({ image }) => image!.id));
  const shown = [
    ...[...added, ...(media?.images ?? [])].map((photo) => ({ at: photo.created_at, photo })),
    ...(media?.videos ?? []).map((video) => ({ at: video.created_at, video })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  const tiles: Tile[] = shown.map((item) => ('photo' in item
    ? { kind: 'photo', key: photoKey(item.photo.id), photo: item.photo, alt: describe('Photo', item.photo), isNew: newIds.has(item.photo.id) }
    : { kind: 'video', key: videoKey(item.video.id), video: item.video, alt: describe('Video', item.video) }));
  const onTheWay: Tile[] = uploads
    .filter(({ status }) => status !== 'done')
    .map((upload) => ({ kind: 'upload', key: upload.id, upload }));

  const viewerItems = tiles.flatMap((tile): ViewerItem[] => {
    if (tile.kind === 'upload') return [];
    const item: AnimalImage | AnimalVideo = tile.kind === 'photo' ? tile.photo : tile.video;
    return [{
      key: tile.key,
      url: tile.kind === 'photo' ? tile.photo.image_url : tile.video.video_url,
      isVideo: tile.kind === 'video',
      alt: tile.alt,
      caption: item.caption || undefined,
      meta: [item.user && formatDisplayName(item.user), dayWritten(item.created_at, timeZone)].filter(Boolean).join(' · '),
    }];
  });

  // --- The one that is open is in the address, so that Back closes it ---

  const openId = searchParams.get('photo') ? photoKey(Number(searchParams.get('photo')))
    : searchParams.get('video') ? videoKey(Number(searchParams.get('video'))) : null;
  const openTile = tiles.find(({ key }) => key === openId);
  const openedHere = Boolean((state as { opened?: boolean } | null)?.opened);

  const addressWith = (key: string | null) => {
    const next = new URLSearchParams(searchParams);
    next.delete('photo');
    next.delete('video');
    if (key) {
      const [kind, id] = key.split('-');
      next.set(kind, id);
    }
    return next;
  };
  const open = (key: string) => setSearchParams(addressWith(key), { state: { ...state, opened: true } });
  const showAnother = (key: string) => {
    setAsking(null);
    setSearchParams(addressWith(key), { replace: true, state });
  };
  // Going back takes a moment, and may not happen twice.
  const openKey = useRef<string | null>(null);
  const shownKey = openTile?.key ?? null;
  useEffect(() => {
    openKey.current = shownKey;
  }, [shownKey]);
  const close = () => {
    if (openKey.current === null) return;
    openKey.current = null;
    setAsking(null);
    if (openedHere) navigate(-1);
    else setSearchParams(addressWith(null), { replace: true, state });
  };

  // One that was just deleted is no surprise.
  const [deletedKey, setDeletedKey] = useState<string | null>(null);
  const isMissing = openId !== null && media !== null && !openTile && openId !== deletedKey;

  // --- Adding ---

  const pick = (asMain: boolean) => {
    forMain.current = asMain;
    inputRef.current?.click();
  };
  const addFiles = (files: File[], asMain = false) => {
    const videos = files.filter(isVideo);
    const photos = files.filter((file) => !isVideo(file));
    if (photos.length > MAX_AT_ONCE) toast.showWarning(`Only the first ${MAX_AT_ONCE} are here. Add the others after these.`);
    if (photos.length > 0) {
      setPicked({ files: photos.slice(0, MAX_AT_ONCE), asMain });
      if (videos.length > 0) toast.showInfo('Add videos by themselves, one at a time.');
    } else if (videos.length > 0) {
      setVideo(videos[0]);
      if (videos.length > 1) toast.showInfo('Add videos one at a time.');
    }
  };
  const isOver = usePhotoDrop(isDesktop && !picked && !video && !openTile, addFiles);

  const upload = (photos: NewPhoto[]) => {
    setPicked(null);
    if (!publicId) return;
    addUploads({ publicId, groupId, animalId, animalName: animal.name }, photos);
    window.scrollTo(0, 0); // to where it says how it goes
  };

  const remove = (ids: string[]) => {
    if (ids.length === 1) removeUploads(ids);
    else openConfirmDialog(`Remove ${ids.length} photos?`, "They haven't been uploaded, and are only on this device.", () => removeUploads(ids));
  };

  // --- Changing ---

  const makeMain = async (photo: AnimalImage) => {
    setBusy(true);
    try {
      await animalsApi.setProfilePicture(groupId, animalId, photo.id);
      setChanges((n) => n + 1);
      toast.showSuccess(`This is ${animal.name}'s main photo now`);
      return true;
    } catch (error) {
      console.error('Failed to set the main photo:', error);
      toast.showError(problemOf(error, "Couldn't make it the main photo. Please try again."));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const editCopy = async (photo: AnimalImage) => {
    setBusy(true);
    try {
      const response = await fetch(photo.image_url);
      if (!response.ok) throw new Error(`The photo gave ${response.status}`);
      const file = await response.blob();
      if (openKey.current !== photoKey(photo.id)) return; // they closed it, or went to another
      close();
      setPicked({ files: [file], asMain: photo.is_profile_picture, copyOf: { caption: photo.caption } });
    } catch (error) {
      console.error('Failed to load the photo:', error);
      toast.showError("Couldn't open the photo to edit it. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const deleteOpen = async (tile: Exclude<Tile, { kind: 'upload' }>) => {
    setBusy(true);
    try {
      if (tile.kind === 'photo') {
        await animalsApi.deleteImage(groupId, animalId, tile.photo.id);
        // It could come back from there otherwise.
        removeUploads(done.filter(({ image }) => image!.id === tile.photo.id).map(({ id }) => id));
      } else {
        await animalsApi.deleteVideo(groupId, animalId, tile.video.id);
      }
      setDeletedKey(tile.key);
      setChanges((n) => n + 1);
      toast.showSuccess(tile.kind === 'photo' ? 'Photo deleted' : 'Video deleted');
      if (openKey.current === tile.key) close();
    } catch (error) {
      console.error('Failed to delete it:', error);
      toast.showError(problemOf(error, `Couldn't delete the ${tile.kind}. Please try again.`));
    } finally {
      setBusy(false);
      setAsking(null);
    }
  };

  const actionsFor = (tile: Exclude<Tile, { kind: 'upload' }>) => {
    const isPhoto = tile.kind === 'photo';
    const isMain = isPhoto && tile.photo.is_profile_picture;
    const canDelete = isAdmin || (isPhoto ? tile.photo : tile.video).user_id === user?.id;
    if (asking === tile.key) {
      return (
        <ConfirmFooter
          question={isPhoto ? 'Delete this photo? It also goes from any note that shows it.' : 'Delete this video?'}
          cancelLabel="Keep it"
          confirmLabel="Delete"
          busy={busy}
          onCancel={() => setAsking(null)}
          onConfirm={() => deleteOpen(tile)}
        />
      );
    }
    return (
      <>
        {isMain && <span className="nl-badge nl-badge--good">Main photo</span>}
        {isPhoto && !isMain && (
          <button type="button" className="nl-button" disabled={busy} onClick={() => makeMain(tile.photo)}>Make main photo</button>
        )}
        {isPhoto && <button type="button" className="nl-button" disabled={busy} onClick={() => editCopy(tile.photo)}>Edit</button>}
        {canDelete && !isMain && (
          <button type="button" className="nl-text-button nl-text-button--danger" disabled={busy} onClick={() => setAsking(tile.key)}>Delete</button>
        )}
        {canDelete && isMain && (
          <span className="nl-card__meta">To delete it, make another photo the main one first.</span>
        )}
      </>
    );
  };

  const { facts, daysHere } = animalFacts(animal, todayInZone(timeZone));
  const mainPhoto = tiles.find((tile) => tile.kind === 'photo' && tile.photo.is_profile_picture);
  const newest = done.length === 1 ? done[0].image! : undefined;
  const newestIsMain = newest && mainPhoto?.key === photoKey(newest.id);
  const canMakeMain = newest && !newestIsMain && (!done[0].asMain || done[0].mainFailed);
  const everything = [...onTheWay, ...tiles];

  return (
    <div className="nl-page nl-animal nl-photos">
      <section className="nl-photos__who" aria-label="Profile">
        <div className="nl-photos__avatar">
          {animal.image_url ? (
            <button
              type="button"
              className="nl-animal__photo"
              aria-label={`See ${animal.name}'s main photo`}
              disabled={!mainPhoto}
              onClick={() => mainPhoto && open(mainPhoto.key)}
            >
              <img src={animal.image_url} alt="" />
            </button>
          ) : (
            <span className="nl-animal__photo" aria-hidden="true">{animal.name.charAt(0)}</span>
          )}
          <button type="button" className="nl-photos__badge" aria-label="Add a new main photo" onClick={() => pick(true)}>
            <CameraIcon />
          </button>
        </div>
        <h1 className="nl-animal__name">{animal.name}</h1>
        <span className="nl-animal__facts">
          {facts.join(' · ')}
          {daysHere !== undefined && <span className="nl-animal__at-shelter"> at shelter</span>}
        </span>
        <span className="nl-photos__status"><StatusPill status={animal.status} /></span>
      </section>

      <AnimalTabs
        groupId={groupId}
        animal={animal}
        group={group}
        tab="photos"
        noteCount={noteCount ?? undefined}
        pictureCount={media ? shown.length : undefined}
      />

      <input
        ref={inputRef}
        type="file"
        hidden
        multiple
        accept="image/*,video/mp4,video/quicktime"
        aria-label="Photos to add"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = ''; // so the same one can be picked again
          addFiles(files, forMain.current);
        }}
      />
      <div className={`nl-photos__add ${isOver ? 'nl-photos__add--over' : ''}`}>
        {isDesktop && (
          <>
            <CameraIcon />
            <p>
              <strong>{isOver ? 'Let go to add them' : 'Drop photos here'}</strong>
              <span>Or paste one. Photos stay whole, and editing is optional.</span>
            </p>
          </>
        )}
        <button type="button" className="nl-button nl-button--main" onClick={() => pick(false)}>
          {isDesktop ? 'Choose photos' : <><CameraIcon />Add photos</>}
        </button>
      </div>

      <UploadStatus
        uploads={uploads}
        isDesktop={isDesktop}
        onRetry={retryUploads}
        onRemove={remove}
        onMakeMain={canMakeMain ? async () => {
          if (await makeMain(newest)) removeUploads([done[0].id]);
        } : undefined}
        onDismiss={() => removeUploads(done.map(({ id }) => id))}
      />
      {!isDesktop && uploads.length === 0 && (
        <p className="nl-photos__hint">Take a photo or pick from your library. Photos stay whole. Editing is optional.</p>
      )}
      {isMissing && <p className="nl-photos__hint" role="status">That one couldn't be found. It may have been deleted.</p>}

      {everything.length > 0 && (
        <PhotoTiles tiles={everything} isDesktop={isDesktop} onOpen={open} onRetry={retryUploads} onRemove={remove} />
      )}
      {failed ? (
        <div className="nl-card nl-animal__message">
          <p>Couldn't load the photos.</p>
          <button type="button" className="nl-button" onClick={() => setChanges(changes + 1)}>Try again</button>
        </div>
      ) : !media ? (
        <p className="nl-photos__hint" role="status">Loading…</p>
      ) : everything.length === 0 ? (
        <div className="nl-card nl-animal__message"><p>No photos of {animal.name} yet.</p></div>
      ) : (
        <p className={`nl-photos__hint ${isDesktop ? '' : 'nl-photos__hint--end'}`}>
          {isDesktop
            ? 'Photos show in their own shape here, so tall and wide photos sit side by side. Click one to see it whole.'
            : 'Tap a photo to see it whole, set it as the main photo or edit it.'}
        </p>
      )}

      {deleted && deleted.length > 0 && (
        <details className="nl-fold">
          <summary>Deleted photos <span className="nl-fold__count">{deleted.length}</span></summary>
          <ul className="nl-fold__list">
            {deleted.map((image) => (
              <li key={image.id}>
                <span className="nl-card__meta">
                  {image.user ? `${formatDisplayName(image.user)} · ` : ''}added {dayWritten(image.created_at, timeZone)}
                  {image.deleted_at && `, deleted ${dayWritten(image.deleted_at, timeZone)}`}
                </span>
                {image.caption && <p className="nl-animal__text">{image.caption}</p>}
              </li>
            ))}
          </ul>
        </details>
      )}

      {/* One dialog at a time: a form with something in it stays, whatever the address says. */}
      {openTile && openTile.kind !== 'upload' && !picked && !video && (
        <PhotoViewer items={viewerItems} current={openTile.key} onShow={showAnother} onClose={close} actions={actionsFor(openTile)} />
      )}
      {picked && (
        <NewPhotoSheet animalName={animal.name} {...picked} onUpload={upload} onClose={() => setPicked(null)} />
      )}
      {video && (
        <BottomSheet isOpen onClose={() => setVideo(null)} title={`New video · ${animal.name}`}>
          <VideoUpload
            groupId={groupId}
            animalId={animalId}
            preselectedFile={video}
            onSuccess={() => {
              setVideo(null);
              setChanges((n) => n + 1);
              toast.showSuccess(`Video added to ${animal.name}`);
            }}
            onCancel={() => setVideo(null)}
          />
        </BottomSheet>
      )}
      <ConfirmDialog
        isOpen={confirmDialog.isOpen}
        title={confirmDialog.title}
        message={confirmDialog.message}
        variant="danger"
        confirmLabel="Remove"
        onConfirm={confirmDialog.onConfirm}
        onCancel={closeConfirmDialog}
      />
    </div>
  );
};

export default PhotosView;
