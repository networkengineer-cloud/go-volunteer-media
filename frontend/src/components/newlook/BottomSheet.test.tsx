import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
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
