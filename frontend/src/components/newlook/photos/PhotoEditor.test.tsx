import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CropStage } from './PhotoEditor';
import { makePicture, NO_EDITS } from './picture';
import type { Area } from './picture';

vi.mock('./picture', async (importOriginal) => ({ ...(await importOriginal<typeof import('./picture')>()), makePicture: vi.fn() }));
// The real one needs sizes.
vi.mock('react-easy-crop', () => ({ default: ({ maxZoom }: { maxZoom: number }) => <output>{maxZoom}</output> }));

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
  vi.mocked(makePicture).mockImplementation(async (source) => ({ blob: source, width: 300, height: 400 }));
});
afterEach(() => {
  vi.resetAllMocks();
});

const maxZoom = async (area?: Area) => {
  render(<CropStage source={new Blob(['x'])} edits={{ ...NO_EDITS, shape: 'free', area }} onArea={() => {}} />);
  return Number((await screen.findByText(/^\d+$/)).textContent);
};

it('zooms up to 5 times', async () => {
  expect(await maxZoom()).toBe(5);
});

it('can zoom enough to show a small crop again as it was', async () => {
  expect(await maxZoom({ x: 40, y: 40, width: 4, height: 10 })).toBe(25);
});
