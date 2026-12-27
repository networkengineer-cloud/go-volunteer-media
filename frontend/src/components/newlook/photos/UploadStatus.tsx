import React from 'react';
import { AlertIcon, CheckIcon, CloseIcon, UploadIcon } from '../icons';
import type { Upload } from './uploads';

const count = (n: number) => (n === 1 ? '1 photo' : `${n} photos`);

interface UploadStatusProps {
  uploads: Upload[];
  // On desktop, the tiles of the failed ones have the buttons.
  isDesktop: boolean;
  onRetry: (ids: string[]) => void;
  onRemove: (ids: string[]) => void;
  // For the one that was just added, unless it is the main photo already.
  onMakeMain?: () => void;
  onDismiss: () => void;
}

// How the uploads for this animal are going.
const UploadStatus: React.FC<UploadStatusProps> = ({ uploads, isDesktop, onRetry, onRemove, onMakeMain, onDismiss }) => {
  const active = uploads.filter(({ status }) => status === 'waiting' || status === 'uploading');
  const failed = uploads.filter(({ status }) => status === 'failed');
  const done = uploads.filter(({ status }) => status === 'done');
  const problems = new Set(failed.map(({ problem }) => problem));
  const failedIds = failed.map(({ id }) => id);
  const one = failed.length === 1;
  const last = done[done.length - 1];

  let added = '';
  if (last) {
    added = done.length === 1 ? `Photo added to ${last.animalName}.` : `${done.length} photos added to ${last.animalName}.`;
    const wantedMain = done.find(({ asMain }) => asMain);
    if (wantedMain?.mainFailed) added += " It couldn't be made the main photo.";
  }

  return (
    <>
      <div role="status" className="nl-uploads">
        {active.length > 0 && (
          <div className={`nl-uploads__active ${isDesktop ? 'nl-visually-hidden' : ''}`}>
            <UploadIcon />
            <span>Uploading {count(active.length)}. You can keep using the app.</span>
          </div>
        )}
      </div>

      {failed.length > 0 && (
        <div role="alert" className={`nl-uploads__failed ${isDesktop ? 'nl-visually-hidden' : ''}`}>
          <p className="nl-uploads__problem">
            <AlertIcon />
            <span>
              {one ? "The photo didn't upload." : `${count(failed.length)} didn't upload.`} {problems.size === 1 && failed[0].problem}
            </span>
          </p>
          <p className="nl-uploads__kept">
            {failed.every(({ kept }) => kept)
              ? `Your ${one ? 'photo and caption are' : 'photos and captions are'} kept on this phone until ${one ? 'it goes' : 'they go'} through.`
              : `This phone can't keep ${one ? 'it' : 'them'} for you, so don't close the app before ${one ? 'it goes' : 'they go'} through.`}
          </p>
          {!isDesktop && (
            <div className="nl-uploads__buttons">
              <button type="button" className="nl-button nl-button--main" onClick={() => onRetry(failedIds)}>
                {one ? 'Try again' : 'Try all again'}
              </button>
              <button type="button" className="nl-button" onClick={() => onRemove(failedIds)}>
                {one ? 'Remove' : 'Remove all'}
              </button>
            </div>
          )}
        </div>
      )}

      {last && (
        <div className="nl-saved">
          <div className="nl-saved__message">
            <CheckIcon />
            <span role="status">{added}</span>
            {onMakeMain && (
              <button type="button" className="nl-text-button nl-uploads__main" onClick={onMakeMain}>Make main photo</button>
            )}
            <button type="button" className="nl-saved__close" aria-label="Close" onClick={onDismiss}>
              <CloseIcon />
            </button>
          </div>
        </div>
      )}
    </>
  );
};

export default UploadStatus;
