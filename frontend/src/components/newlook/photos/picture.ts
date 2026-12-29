// Pictures as they are sent: turned the right way up, small enough to upload,
// and always a JPEG. The server ignores which way a phone was held, and can't
// read every format that a browser can.

export interface Picture {
  blob: Blob;
  width: number;
  height: number;
}

// In percent of the turned picture.
export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Shape = 'whole' | 'square' | '4:3' | 'free';

export interface Edits {
  // Quarter turns clockwise, before flipping.
  turns: number;
  flipped: boolean;
  shape: Shape;
  // What stays, once something was cut off.
  area?: Area;
}

export const NO_EDITS: Edits = { turns: 0, flipped: false, shape: 'whole' };

const MAX_SIDE = 2400;
const QUALITY = 0.9;

const isWhole = (area: Area) => area.width > 99.5 && area.height > 99.5;

export const isCropped = ({ area }: Edits) => area !== undefined && !isWhole(area);
export const isEdited = (edits: Edits) => edits.turns !== 0 || edits.flipped || isCropped(edits);

const WHOLE: Area = { x: 0, y: 0, width: 100, height: 100 };
const SIDES = ['x', 'y', 'width', 'height'] as const;

// Whether both give the same picture. The editor reports the area a little off, which
// counts for more the smaller it is.
export const isSameEdit = (a: Edits, b: Edits) =>
  a.turns === b.turns && a.flipped === b.flipped
  && SIDES.every((side) => {
    const [areaA, areaB] = [a.area ?? WHOLE, b.area ?? WHOLE];
    const size = side === 'x' || side === 'width' ? areaB.width : areaB.height;
    return Math.abs(areaA[side] - areaB[side]) < size * 0.005;
  });

// A quarter turn to the left, as it looks. What was cut off comes back.
export const rotated = ({ turns, flipped, shape }: Edits): Edits =>
  ({ turns: (turns + (flipped ? 1 : 3)) % 4, flipped, shape });

export const mirrored = ({ area, ...edits }: Edits): Edits =>
  ({ ...edits, flipped: !edits.flipped, area: area && { ...area, x: 100 - area.x - area.width } });

async function loadImage(source: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(source);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// The picture with its edits. Always made from the original, so that it is
// compressed only once. Fails for a file that this browser can't show.
export async function makePicture(source: Blob, edits: Edits = NO_EDITS): Promise<Picture> {
  const image = await loadImage(source);
  const { naturalWidth, naturalHeight } = image;
  const onItsSide = edits.turns % 2 === 1;
  const fullWidth = onItsSide ? naturalHeight : naturalWidth;
  const fullHeight = onItsSide ? naturalWidth : naturalHeight;
  const area = edits.area && isCropped(edits) ? edits.area : WHOLE;
  const cropWidth = (fullWidth * area.width) / 100;
  const cropHeight = (fullHeight * area.height) / 100;
  const scale = Math.min(1, MAX_SIDE / Math.max(cropWidth, cropHeight));

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(cropWidth * scale));
  canvas.height = Math.max(1, Math.round(cropHeight * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas to draw on');
  // A JPEG has no transparency, and would show it as black.
  context.fillStyle = 'white';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingQuality = 'high';
  context.scale(canvas.width / cropWidth, canvas.height / cropHeight);
  context.translate((-fullWidth * area.x) / 100, (-fullHeight * area.y) / 100);
  context.translate(fullWidth / 2, fullHeight / 2);
  if (edits.flipped) context.scale(-1, 1);
  context.rotate((edits.turns * Math.PI) / 2);
  context.drawImage(image, -naturalWidth / 2, -naturalHeight / 2);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', QUALITY));
  if (!blob) throw new Error('The picture could not be made');
  return { blob, width: canvas.width, height: canvas.height };
}

const RATIOS = [[1, 1], [5, 4], [4, 3], [3, 2], [16, 9], [2, 1]];

// "2:3", for shapes that have a name like that.
export function ratioName(width: number, height: number): string | undefined {
  const long = Math.max(width, height) / Math.min(width, height);
  const ratio = RATIOS.find(([a, b]) => Math.abs(long / (a / b) - 1) < 0.02);
  return ratio && (width >= height ? ratio : [...ratio].reverse()).join(':');
}
