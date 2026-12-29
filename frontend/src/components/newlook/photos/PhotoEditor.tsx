import React, { useCallback, useEffect, useRef, useState } from 'react';
import Cropper from 'react-easy-crop';
import { FlipIcon, RotateIcon } from '../icons';
import { makePicture, mirrored, NO_EDITS, rotated } from './picture';
import type { Area, Edits, Shape } from './picture';
import './PhotoEditor.css';

interface Size {
  width: number;
  height: number;
}

const ASPECTS: Partial<Record<Shape, number>> = { square: 1, '4:3': 4 / 3 };
const MAX_ZOOM = 5;
const MIN_BOX = 60;
const KEY_STEP = 12;
const MARGIN = 20; // around the photo, as in the stylesheet

const between = (low: number, value: number, high: number) => Math.min(high, Math.max(low, value));

interface FreeHandlesProps {
  box: Size;
  // The largest the box can be here.
  limit: Size;
  onChange: (box: Size) => void;
}

// Pulls at a corner of the crop. It stays in the middle, so the other corners
// move along.
const FreeHandles: React.FC<FreeHandlesProps> = ({ box, limit, onChange }) => {
  const grabbed = useRef<{ x: number; y: number; box: Size } | null>(null);
  const resize = (width: number, height: number) =>
    onChange({
      width: between(Math.min(MIN_BOX, limit.width), width, limit.width),
      height: between(Math.min(MIN_BOX, limit.height), height, limit.height),
    });

  return (
    <div className="nl-crop__box" style={box}>
      {([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const).map(([toX, toY]) => {
        const isLast = toX === 1 && toY === 1;
        return (
          <button
            key={`${toX} ${toY}`}
            type="button"
            className={`nl-crop__handle nl-crop__handle--${toY < 0 ? 'top' : 'bottom'} nl-crop__handle--${toX < 0 ? 'left' : 'right'}`}
            // One is enough for the keyboard, as all of them do the same.
            tabIndex={isLast ? 0 : -1}
            aria-hidden={!isLast || undefined}
            aria-label={isLast ? 'Size of the crop. Change it with the arrow keys.' : undefined}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              grabbed.current = { x: e.clientX, y: e.clientY, box };
            }}
            onPointerMove={(e) => {
              const from = grabbed.current;
              if (from) resize(from.box.width + 2 * toX * (e.clientX - from.x), from.box.height + 2 * toY * (e.clientY - from.y));
            }}
            onPointerUp={() => {
              grabbed.current = null;
            }}
            onPointerCancel={() => {
              grabbed.current = null;
            }}
            onKeyDown={(e) => {
              const [x, y] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key] ?? [0, 0];
              if (!x && !y) return;
              e.preventDefault();
              resize(box.width + x * KEY_STEP, box.height + y * KEY_STEP);
            }}
          />
        );
      })}
    </div>
  );
};

interface CropStageProps {
  // The original.
  source: Blob;
  edits: Edits;
  onArea: (area: Area) => void;
}

// The picture with the frame of what stays, to zoom and to move. It needs a new
// key when the picture turns or flips, or when the edits are reset.
export const CropStage: React.FC<CropStageProps> = ({ source, edits, onArea }) => {
  const { turns, flipped, shape } = edits;
  const [start] = useState(edits.area);
  const [turned, setTurned] = useState<{ url: string; aspect: number } | null>(null);
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  // How large the frame can be: as the photo when it isn't zoomed, and the stage.
  const [room, setRoom] = useState<{ media: Size; stage: Size } | null>(null);
  const [frame, setFrame] = useState<Size | null>(null);
  // Set by the corners, for a shape of one's own.
  const [box, setBox] = useState<Size | undefined>();
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = true;
    let url: string | undefined;
    makePicture(source, { ...NO_EDITS, turns, flipped })
      .then(({ blob, width, height }) => {
        if (!current) return;
        url = URL.createObjectURL(blob);
        setTurned({ url, aspect: width / height });
      })
      .catch((error) => console.error('Failed to show the photo:', error));
    return () => {
      current = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [source, turns, flipped]);

  // Another shape starts from all of the picture. A free one starts from the
  // shape there was.
  const [shownShape, setShownShape] = useState(shape);
  const startAspect = turned && start ? (start.width / start.height) * turned.aspect : undefined;
  const [freeAspect, setFreeAspect] = useState<number | undefined>();
  if (shownShape !== shape) {
    setShownShape(shape);
    setBox(undefined);
    if (shape === 'free' && frame) setFreeAspect(frame.width / frame.height);
    else {
      setZoom(1);
      setCrop({ x: 0, y: 0 });
    }
  }

  const reportArea = useCallback((area: Area) => onArea(area), [onArea]);
  // The frame fills the stage again when a crop is opened again, so a small one
  // needs more zoom than it was made with. With less, it would become larger.
  const maxZoom = start ? Math.max(MAX_ZOOM, 100 / Math.min(start.width, start.height)) : MAX_ZOOM;
  const zoomBy = (factor: number) => setZoom((now) => between(1, now * factor, maxZoom));
  const aspect = turned && (shape === 'free' ? freeAspect ?? startAspect ?? turned.aspect : ASPECTS[shape] ?? turned.aspect);

  return (
    <div
      ref={stageRef}
      className="nl-crop"
      onKeyDown={(e) => {
        if (e.key === '+' || e.key === '=') zoomBy(1.1);
        else if (e.key === '-') zoomBy(1 / 1.1);
      }}
    >
      {turned && aspect ? (
        <>
          <Cropper
            image={turned.url}
            crop={crop}
            zoom={zoom}
            maxZoom={maxZoom}
            aspect={aspect}
            cropSize={shape === 'free' ? box : undefined}
            onCropChange={setCrop}
            onZoomChange={setZoom}
            onCropAreaChange={reportArea}
            onCropSizeChange={setFrame}
            setMediaSize={(media) => {
              const { clientWidth, clientHeight } = stageRef.current!;
              setRoom({ media, stage: { width: clientWidth - 2 * MARGIN, height: clientHeight - 2 * MARGIN } });
            }}
            initialCroppedAreaPercentages={start}
            keyboardStep={6}
            mediaProps={{ alt: 'Your photo' }}
            cropperProps={{ 'aria-label': 'What stays of the photo. Move it with the arrow keys, and zoom with plus and minus.', role: 'group' }}
            classes={{ containerClassName: 'nl-crop__area', cropAreaClassName: 'nl-crop__frame' }}
          />
          {shape === 'free' && frame && room && (
            <FreeHandles
              box={box ?? frame}
              limit={{
                width: Math.min(room.media.width * zoom, room.stage.width),
                height: Math.min(room.media.height * zoom, room.stage.height),
              }}
              onChange={setBox}
            />
          )}
        </>
      ) : (
        <p className="nl-crop__loading" role="status">Loading…</p>
      )}
    </div>
  );
};

const SHAPES: [Shape, string][] = [['whole', 'Whole'], ['square', 'Square'], ['4:3', '4:3'], ['free', 'Free']];

interface EditToolsProps {
  edits: Edits;
  onChange: (edits: Edits) => void;
}

export const EditTools: React.FC<EditToolsProps> = ({ edits, onChange }) => (
  <div className="nl-edit-tools">
    <span className="nl-field__label" aria-hidden="true">Shape</span>
    <div className="nl-edit-tools__shapes" role="group" aria-label="Shape">
      {SHAPES.map(([shape, label]) => (
        <button
          key={shape}
          type="button"
          className="nl-chip"
          aria-pressed={edits.shape === shape}
          onClick={() => onChange({ ...edits, shape })}
        >
          {label}
        </button>
      ))}
    </div>
    <div className="nl-edit-tools__turns">
      <button type="button" className="nl-button" onClick={() => onChange(rotated(edits))}><RotateIcon />Rotate</button>
      <button type="button" className="nl-button" onClick={() => onChange(mirrored(edits))}><FlipIcon />Flip</button>
    </div>
  </div>
);
