import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEvent, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import BottomSheet from './BottomSheet';

const Example = ({ onClose = () => {} }: { onClose?: () => void }) => {
  const [open, setOpen] = useState(false);
  return (
    <div data-testid="page">
      <button onClick={() => setOpen(true)}>Filter</button>
      <BottomSheet
        isOpen={open}
        onClose={() => {
          setOpen(false);
          onClose();
        }}
        title="Filter the feed"
        action={<button>Clear all</button>}
        footer={<button>Show notes</button>}
      >
        <button>Sessions</button>
      </BottomSheet>
    </div>
  );
};

const openSheet = async (onClose?: () => void) => {
  render(<Example onClose={onClose} />);
  await userEvent.click(screen.getByRole('button', { name: 'Filter' }));
  return screen.getByRole('dialog', { name: 'Filter the feed' });
};

describe('BottomSheet', () => {
  it('renders nothing while closed', () => {
    render(<Example />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens in a portal, takes the focus and locks scrolling', async () => {
    const sheet = await openSheet();
    expect(screen.getByTestId('page')).not.toContainElement(sheet);
    expect(sheet).toHaveAttribute('aria-modal', 'true');
    expect(sheet).toHaveFocus();
    expect(document.body.style.overflow).toBe('hidden');
  });

  it('keeps Tab inside', async () => {
    await openSheet();
    const names = ['Close', 'Clear all', 'Sessions', 'Show notes', 'Close'];
    for (const name of names) {
      await userEvent.tab();
      expect(document.activeElement).toHaveAccessibleName(name);
    }
    await userEvent.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Show notes' })).toHaveFocus();
  });

  it.each([
    ['Escape', () => userEvent.keyboard('{Escape}')],
    ['the handle', () => userEvent.click(screen.getByRole('button', { name: 'Close' }))],
    ['a tap beside it', () => userEvent.click(screen.getByRole('presentation'))],
  ])('closes on %s and gives the focus and scrolling back', async (_, close) => {
    const onClose = vi.fn();
    await openSheet(onClose);
    await close();
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Filter' })).toHaveFocus();
    expect(document.body.style.overflow).toBe('');
  });

  it('stays open when the content is clicked', async () => {
    const sheet = await openSheet();
    await userEvent.click(screen.getByText('Filter the feed'));
    expect(sheet).toBeInTheDocument();
  });
});

describe('dragging a BottomSheet', () => {
  beforeEach(() => {
    // jsdom has no layout and no pointer capture.
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300);
    HTMLElement.prototype.setPointerCapture = vi.fn();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete (HTMLElement.prototype as Partial<HTMLElement>).setPointerCapture;
  });

  const pointer = (type: 'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel', on: Element, y: number, time: number) => {
    const event = createEvent[type](on, { pointerId: 1, isPrimary: true, button: 0, buttons: type === 'pointerUp' ? 0 : 1, clientX: 100, clientY: y });
    Object.defineProperty(event, 'timeStamp', { value: time });
    fireEvent(on, event);
  };
  // To each of the places in turn, one every `ms`.
  const drag = (on: Element, places: number[], ms = 100) => {
    pointer('pointerDown', on, 0, 0);
    places.forEach((y, i) => pointer('pointerMove', on, y, (i + 1) * ms));
    return (type: 'pointerUp' | 'pointerCancel' = 'pointerUp') => pointer(type, on, places[places.length - 1], places.length * ms + 10);
  };
  const handle = () => screen.getByRole('button', { name: 'Close' });

  it.each([
    ['the handle', handle],
    ['the title', () => screen.getByText('Filter the feed')],
  ])('follows a drag down by %s and closes', async (_, grip) => {
    const onClose = vi.fn();
    const sheet = await openSheet(onClose);
    const end = drag(grip(), [40, 80, 110]);
    expect(sheet.style.transform).toBe('translateY(110px)');
    end();
    expect(onClose).toHaveBeenCalledOnce();
    expect(sheet).not.toBeInTheDocument();
  });

  it('closes on a short flick', async () => {
    const sheet = await openSheet();
    drag(handle(), [15, 40], 16)();
    expect(sheet).not.toBeInTheDocument();
  });

  it.each([
    ['a short drag', [20, 40], 'pointerUp'],
    ['a drag that goes back up', [150, 20], 'pointerUp'],
    ['a drag up', [-40, -150], 'pointerUp'],
    ['a drag the browser takes over', [80, 150], 'pointerCancel'],
  ] as const)('goes back after %s', async (_, places, end) => {
    const onClose = vi.fn();
    const sheet = await openSheet(onClose);
    drag(handle(), [...places])(end);
    expect(onClose).not.toHaveBeenCalled();
    expect(sheet.style.transform).toBe('');
    expect(sheet).not.toHaveAttribute('data-dragging');
  });

  it('does not take the click after a short drag for a tap', async () => {
    const sheet = await openSheet();
    drag(handle(), [20, 40])();
    fireEvent.click(handle(), { detail: 1 });
    expect(sheet).toBeInTheDocument();
    await userEvent.click(handle());
    expect(sheet).not.toBeInTheDocument();
  });

  it('goes back when it may not close yet', () => {
    const onClose = vi.fn();
    render(<BottomSheet isOpen onClose={onClose} title="Saving">…</BottomSheet>);
    drag(handle(), [40, 80, 110])();
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.getByRole('dialog').style.transform).toBe('');
  });

  it('stays put on desktop', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    const sheet = await openSheet();
    drag(handle(), [40, 80, 110])();
    expect(sheet).toBeInTheDocument();
  });
});
