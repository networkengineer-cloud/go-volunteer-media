import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDialog } from '../../../hooks/useDialog';
import { BackIcon, CloseIcon, ForwardIcon } from '../icons';
import '../controls.css';
import './PhotoViewer.css';

export interface ViewerItem {
  key: string;
  url: string;
  isVideo?: boolean;
  alt: string;
  caption?: string;
  meta?: string;
}

interface PhotoViewerProps {
  items: ViewerItem[];
  // The key of the one shown.
  current: string;
  onShow: (key: string) => void;
  onClose: () => void;
  // Under the photo, made with the classes nl-button and nl-text-button.
  actions?: React.ReactNode;
}

const SWIPE_DISTANCE = 50;

// The picture is drawn with object-fit: contain, so the bars beside it are part
// of the <img> and only the position of a click tells them apart.
const isBesidePicture = (e: React.MouseEvent<HTMLImageElement>) => {
  const img = e.currentTarget;
  if (!img.naturalWidth || !img.naturalHeight) return false;
  const box = img.getBoundingClientRect();
  const scale = Math.min(box.width / img.naturalWidth, box.height / img.naturalHeight);
  return (
    Math.abs(e.clientX - (box.left + box.width / 2)) > (img.naturalWidth * scale) / 2 ||
    Math.abs(e.clientY - (box.top + box.height / 2)) > (img.naturalHeight * scale) / 2
  );
};

// Keyed by the item, so that a failure or a playing video doesn't carry over.
const Media: React.FC<{ item: ViewerItem; onClose: () => void }> = ({ item, onClose }) => {
  const [failed, setFailed] = useState(false);

  if (item.isVideo) {
    // tabIndex puts it inside useDialog's focus trap.
    return <video className="nl-viewer__media" src={item.url} aria-label={item.alt} controls playsInline tabIndex={0} />;
  }
  if (failed) {
    return (
      <p className="nl-viewer__failed" role="status">
        This photo can&apos;t be shown.
      </p>
    );
  }
  return (
    <img
      className="nl-viewer__media"
      src={item.url}
      alt={item.alt}
      onError={() => setFailed(true)}
      onClick={(e) => {
        if (isBesidePicture(e)) onClose();
      }}
    />
  );
};

type OpenViewerProps = Omit<PhotoViewerProps, 'current'> & { index: number };

const OpenViewer: React.FC<OpenViewerProps> = ({ items, index, onShow, onClose, actions }) => {
  const item = items[index];
  const hasOthers = items.length > 1;
  const position = `${index + 1} of ${items.length}`;
  const kind = item.isVideo ? 'Video' : 'Photo';
  const swipeStart = useRef<{ x: number; y: number } | null>(null);

  const dialogRef = useDialog(true, () => {
    // Escape belongs to a dialog on top of this one, which holds the focus.
    const active = document.activeElement;
    if (active && active !== document.body && !dialogRef.current?.contains(active)) return;
    onClose();
  });

  const step = (by: number) => {
    const other = items[index + by];
    if (other) onShow(other.key);
  };

  useEffect(() => {
    const handleArrows = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      // Alt+Left is the browser's Back.
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const target = e.target as Element;
      if (target !== document.body && !dialogRef.current?.contains(target)) return;
      // They seek in a video and move the cursor in a field.
      if (target.closest('video, input, textarea')) return;
      step(e.key === 'ArrowLeft' ? -1 : 1);
    };
    document.addEventListener('keydown', handleArrows);
    return () => document.removeEventListener('keydown', handleArrows);
  });

  // A focused button can disappear, at either end or with the item's actions.
  useEffect(() => {
    if (document.activeElement === document.body) dialogRef.current?.focus();
  });

  const onTouchStart = (e: React.TouchEvent) => {
    // Two fingers are a pinch, a drag on a zoomed page moves around it, and a
    // drag on a video seeks.
    const ignored =
      e.touches.length !== 1 || (window.visualViewport?.scale ?? 1) > 1 || (e.target as Element).closest('video');
    swipeStart.current = ignored ? null : { x: e.touches[0].clientX, y: e.touches[0].clientY };
  };

  const onTouchEnd = (e: React.TouchEvent) => {
    const start = swipeStart.current;
    swipeStart.current = null;
    if (!start) return;
    const x = e.changedTouches[0].clientX - start.x;
    const y = e.changedTouches[0].clientY - start.y;
    if (Math.abs(x) > SWIPE_DISTANCE && Math.abs(x) > Math.abs(y)) step(x < 0 ? 1 : -1);
  };

  return createPortal(
    // Dark in both themes, so the tokens inside are the dark ones.
    <div
      ref={dialogRef}
      className="nl-viewer nl-page"
      data-theme="dark"
      role="dialog"
      aria-modal="true"
      aria-label={hasOthers ? `${kind} ${position}` : kind}
      tabIndex={-1}
    >
      <div className="nl-viewer__bar">
        <button type="button" className="nl-viewer__close" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </button>
        {hasOthers && (
          <span className="nl-viewer__count" aria-live="polite">
            {position}
          </span>
        )}
      </div>
      <div
        className="nl-viewer__stage"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
        onTouchStart={onTouchStart}
        onTouchMove={(e) => {
          if (e.touches.length > 1) swipeStart.current = null;
        }}
        onTouchEnd={onTouchEnd}
        onTouchCancel={() => {
          swipeStart.current = null;
        }}
      >
        {index > 0 && (
          <button type="button" className="nl-viewer__step nl-viewer__step--previous" aria-label="Previous" onClick={() => step(-1)}>
            <BackIcon />
          </button>
        )}
        <Media key={item.key} item={item} onClose={onClose} />
        {index < items.length - 1 && (
          <button type="button" className="nl-viewer__step nl-viewer__step--next" aria-label="Next" onClick={() => step(1)}>
            <ForwardIcon />
          </button>
        )}
      </div>
      <div className="nl-viewer__info">
        {item.caption && (
          // Keyed so a long one starts at the top.
          <p key={item.key} className="nl-viewer__caption">
            {item.caption}
          </p>
        )}
        {item.meta && <p className="nl-viewer__meta">{item.meta}</p>}
        {actions && <div className="nl-viewer__actions">{actions}</div>}
      </div>
    </div>,
    document.body,
  );
};

// A photo or video, whole, over the page.
const PhotoViewer: React.FC<PhotoViewerProps> = ({ current, ...props }) => {
  const index = props.items.findIndex((item) => item.key === current);
  return index < 0 ? null : <OpenViewer {...props} index={index} />;
};

export default PhotoViewer;
