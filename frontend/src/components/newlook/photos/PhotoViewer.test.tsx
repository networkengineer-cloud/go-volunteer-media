import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import PhotoViewer, { type ViewerItem } from './PhotoViewer';

const items: ViewerItem[] = [
  { key: 'a', url: '/a.jpg', alt: 'Rex running', caption: 'Morning run', meta: 'Sam V. · Dec 27' },
  { key: 'b', url: '/b.mp4', alt: 'Rex barking', isVideo: true },
  { key: 'c', url: '/c.jpg', alt: 'Rex asleep' },
];

interface ExampleProps {
  list?: ViewerItem[];
  first?: string;
  onClose?: () => void;
}

const Example = ({ list = items, first = 'a', onClose = () => {} }: ExampleProps) => {
  const [current, setCurrent] = useState('');
  return (
    <div data-testid="page">
      <button onClick={() => setCurrent(first)}>Open</button>
      <PhotoViewer
        items={list}
        current={current}
        onShow={setCurrent}
        onClose={() => {
          setCurrent('');
          onClose();
        }}
        actions={<button className="nl-button">Download</button>}
      />
    </div>
  );
};

const open = async (props: ExampleProps = {}) => {
  render(<Example {...props} />);
  await userEvent.click(screen.getByRole('button', { name: 'Open' }));
  return screen.getByRole('dialog');
};

const swipe = (element: Element, x: number, y = 0, fingers = 1) => {
  const at = (clientX: number, clientY: number) => Array.from({ length: fingers }, () => ({ clientX, clientY }));
  fireEvent.touchStart(element, { touches: at(200, 200) });
  fireEvent.touchEnd(element, { touches: [], changedTouches: at(200 + x, 200 + y) });
};

const shown = (name: string) => expect(screen.getByRole('dialog')).toHaveAccessibleName(name);

describe('PhotoViewer', () => {
  it('shows the photo with its place, texts and actions, always dark', async () => {
    const dialog = await open();
    shown('Photo 1 of 3');
    expect(screen.getByTestId('page')).not.toContainElement(dialog);
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('data-theme', 'dark');
    expect(dialog).toHaveFocus();
    expect(screen.getByText('1 of 3')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Rex running' })).toHaveAttribute('src', '/a.jpg');
    expect(screen.getByText('Morning run')).toBeInTheDocument();
    expect(screen.getByText('Sam V. · Dec 27')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument();
  });

  it('steps with the buttons, stops at the ends and keeps the focus', async () => {
    const dialog = await open();
    expect(screen.queryByRole('button', { name: 'Previous' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    shown('Video 2 of 3');
    expect(screen.getByLabelText('Rex barking')).toHaveAttribute('controls');

    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    shown('Photo 3 of 3');
    expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument();
    expect(dialog).toHaveFocus();

    await userEvent.click(screen.getByRole('button', { name: 'Previous' }));
    shown('Video 2 of 3');
  });

  it('steps with the arrow keys and stops at the ends', async () => {
    await open({ first: 'c' });
    await userEvent.keyboard('{ArrowRight}');
    shown('Photo 3 of 3');
    await userEvent.keyboard('{ArrowLeft}');
    shown('Video 2 of 3');
  });

  it('leaves the arrow keys to a video and to what is on top', async () => {
    await open({ first: 'b' });
    fireEvent.keyDown(screen.getByLabelText('Rex barking'), { key: 'ArrowRight' });
    shown('Video 2 of 3');

    const outside = document.body.appendChild(document.createElement('button'));
    fireEvent.keyDown(outside, { key: 'ArrowRight' });
    shown('Video 2 of 3');
    outside.remove();
  });

  it('steps on a swipe sideways with one finger', async () => {
    await open();
    swipe(screen.getByRole('img'), -80);
    shown('Video 2 of 3');
    swipe(screen.getByLabelText('Rex barking'), -80);
    shown('Video 2 of 3');

    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    swipe(screen.getByRole('img'), 80);
    shown('Video 2 of 3');
  });

  it.each([
    ['is short', -40, 0, 1],
    ['is mostly up or down', -60, 90, 1],
    ['has two fingers', -80, 0, 2],
  ])('stays on a swipe that %s', async (_, x, y, fingers) => {
    await open();
    swipe(screen.getByRole('img'), x, y, fingers);
    shown('Photo 1 of 3');
  });

  it.each([
    ['Escape', () => userEvent.keyboard('{Escape}')],
    ['Close', () => userEvent.click(screen.getByRole('button', { name: 'Close' }))],
    ['a click beside it', () => userEvent.click(screen.getByRole('img').parentElement!)],
  ])('closes on %s and gives the focus back', async (_, close) => {
    const onClose = vi.fn();
    await open({ onClose });
    await close();
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus();
  });

  it('stays open when the photo, a text or an action is clicked', async () => {
    const onClose = vi.fn();
    await open({ onClose });
    await userEvent.click(screen.getByRole('img'));
    await userEvent.click(screen.getByText('Morning run'));
    await userEvent.click(screen.getByText('Sam V. · Dec 27'));
    await userEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes on a click in the bars beside the picture itself', async () => {
    const onClose = vi.fn();
    await open({ onClose });
    const img = screen.getByRole('img');
    // A square picture in a wide box: drawn from x=50 to x=150.
    Object.defineProperties(img, { naturalWidth: { value: 500 }, naturalHeight: { value: 500 } });
    img.getBoundingClientRect = () => new DOMRect(0, 0, 200, 100);

    fireEvent.click(img, { clientX: 100, clientY: 50 });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(img, { clientX: 20, clientY: 50 });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('has no arrows or count with a single item', async () => {
    await open({ list: [items[0]] });
    shown('Photo');
    expect(screen.queryByRole('button', { name: 'Previous' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument();
    expect(screen.queryByText('1 of 1')).not.toBeInTheDocument();
  });

  it('says when a photo cannot be shown, until another is', async () => {
    await open();
    fireEvent.error(screen.getByRole('img'));
    expect(screen.getByRole('status')).toHaveTextContent("This photo can't be shown.");

    await userEvent.keyboard('{ArrowRight}{ArrowRight}');
    expect(screen.getByRole('img', { name: 'Rex asleep' })).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('renders nothing for a key it does not have', async () => {
    render(<Example first="gone" />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe('');
  });
});
