import React from 'react';
import type { AnimalImage, AnimalVideo } from '../../../api/client';
import { AlertIcon, PlayIcon } from '../icons';
import type { Upload } from './uploads';

export type Tile =
  | { kind: 'photo'; key: string; photo: AnimalImage; alt: string; isNew: boolean }
  | { kind: 'video'; key: string; video: AnimalVideo; alt: string }
  | { kind: 'upload'; key: string; upload: Upload };

const DESKTOP_COLUMNS = 5;

interface PhotoTilesProps {
  tiles: Tile[];
  isDesktop: boolean;
  onOpen: (key: string) => void;
  onRetry: (ids: string[]) => void;
  onRemove: (ids: string[]) => void;
}

// Squares on phones. On desktop, columns of photos in their own shape.
const PhotoTiles: React.FC<PhotoTilesProps> = ({ tiles, isDesktop, onOpen, onRetry, onRemove }) => {
  const shape = (width: number, height: number) =>
    isDesktop && width && height ? { aspectRatio: `${width} / ${height}` } : undefined;

  const tileOf = (tile: Tile) => {
    if (tile.kind === 'upload') {
      const { upload } = tile;
      const failed = upload.status === 'failed';
      return (
        <li key={tile.key} className={`nl-tile nl-tile--${failed ? 'failed' : 'uploading'}`}>
          <img src={upload.url} alt={upload.caption || 'Your photo'} style={shape(upload.width, upload.height)} />
          {failed ? (
            <div className="nl-tile__failed">
              {!isDesktop && <AlertIcon />}
              <strong>Not uploaded</strong>
              {isDesktop && (
                <>
                  <span>{upload.problem}</span>
                  <button type="button" className="nl-button nl-button--main" onClick={() => onRetry([upload.id])}>Try again</button>
                  <button type="button" className="nl-text-button" onClick={() => onRemove([upload.id])}>Remove</button>
                </>
              )}
            </div>
          ) : (
            <>
              <span className="nl-on-photo nl-tile__top">{upload.status === 'waiting' ? 'Waiting' : 'Uploading'}</span>
              <progress className="nl-tile__progress" aria-label="Uploading" value={upload.progress} />
            </>
          )}
        </li>
      );
    }
    const isPhoto = tile.kind === 'photo';
    const isNew = isPhoto && tile.isNew;
    return (
      <li key={tile.key} className={`nl-tile ${isNew ? 'nl-tile--new' : ''}`}>
        <button type="button" className="nl-tile__open" onClick={() => onOpen(tile.key)}>
          <img
            src={isPhoto ? tile.photo.image_url : tile.video.thumbnail_url}
            alt={tile.alt}
            loading="lazy"
            style={isPhoto ? shape(tile.photo.width, tile.photo.height) : undefined}
          />
          {!isPhoto && <span className="nl-tile__play"><PlayIcon /></span>}
          {isPhoto && tile.photo.is_profile_picture && <span className="nl-on-photo nl-tile__top">Main</span>}
          {isNew && <span className="nl-on-photo">New</span>}
        </button>
      </li>
    );
  };

  if (!isDesktop) return <ul className="nl-tiles" aria-label="Photos and videos">{tiles.map(tileOf)}</ul>;
  return (
    <div className="nl-tiles-columns" role="group" aria-label="Photos and videos">
      {Array.from({ length: DESKTOP_COLUMNS }, (_, column) => (
        <ul key={column} className="nl-tiles-column">
          {tiles.filter((_, i) => i % DESKTOP_COLUMNS === column).map(tileOf)}
        </ul>
      ))}
    </div>
  );
};

export default PhotoTiles;
