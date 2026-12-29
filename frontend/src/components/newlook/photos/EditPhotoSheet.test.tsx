import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import EditPhotoSheet from './EditPhotoSheet';
import { NO_EDITS } from './picture';
import type { Area, Edits } from './picture';

// The real stage needs a canvas and a size. The tests say when it is ready.
const stage = vi.hoisted(() => ({ report: (() => {}) as (area: { x: number; y: number; width: number; height: number }) => void }));
vi.mock('./PhotoEditor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./PhotoEditor')>()),
  CropStage: ({ onArea }: { onArea: (area: Area) => void }) => {
    stage.report = onArea;
    return null;
  },
}));

const whole = { x: 0, y: 0, width: 100, height: 100 };
const square = { x: 0, y: 12.5, width: 100, height: 75 };
const report = (area: Area) => act(() => stage.report(area));
const button = (name: string) => screen.getByRole('button', { name });
const click = (name: string) => userEvent.click(button(name));
const renderSheet = (edits: Edits = NO_EDITS) => {
  const onDone = vi.fn(async () => true);
  const onClose = vi.fn();
  render(<EditPhotoSheet file={new Blob(['x'])} edits={edits} onDone={onDone} onClose={onClose} />);
  return { onDone, onClose };
};

describe.each([['phones', false], ['desktop', true]])('EditPhotoSheet on %s', (_, isDesktop) => {
  beforeEach(() => {
    vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
      ({ matches: isDesktop, media: query, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is done only once the turned photo shows what stays of it', async () => {
    const { onDone } = renderSheet();
    expect(button('Done')).toBeDisabled();
    report(whole);
    await click('Square');
    report(square);
    expect(button('Done')).toBeEnabled();

    await click('Rotate');
    expect(button('Done')).toBeDisabled();
    report(square);
    await click('Done');
    expect(onDone).toHaveBeenCalledWith({ turns: 3, flipped: false, shape: 'square', area: square });
  });

  // It would change the size of the stage, and with that the crop.
  it('keeps Reset in its place, whatever was changed', async () => {
    renderSheet();
    expect(button('Reset')).toBeInTheDocument();
    report(whole);
    report(square);
    expect(button('Reset')).toBeInTheDocument();
    await click('Reset');
    report(whole);
    expect(button('Reset')).toBeInTheDocument();
  });

  it('either discards the edits or uses them', async () => {
    const { onDone, onClose } = renderSheet();
    report(square);
    await click('Cancel');
    expect(screen.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument();
    await click('Discard');
    expect(onClose).toHaveBeenCalledOnce();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('notices a small change of a small crop, but not how it is rounded', async () => {
    const small = { x: 40, y: 40, width: 5, height: 5 };
    const { onDone } = renderSheet({ ...NO_EDITS, shape: 'free', area: small });
    report({ ...small, x: 40.001 });
    await click('Cancel');
    expect(screen.queryByRole('button', { name: 'Discard' })).not.toBeInTheDocument();
    report({ ...small, x: 40.2 });
    await click('Done');
    expect(onDone).toHaveBeenCalledOnce();
  });
});
