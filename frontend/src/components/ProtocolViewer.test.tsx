import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { animalsApi } from '../api/client';
import { ToastProvider } from '../contexts/ToastContext';
import ProtocolViewer from './ProtocolViewer';

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({ promise: Promise.resolve({ numPages: 0, destroy: () => {} }) }),
}));

it('can be used inside a form without sending it', async () => {
  // jsdom has no such thing.
  Blob.prototype.arrayBuffer = () => Promise.resolve(new ArrayBuffer(0));
  vi.spyOn(animalsApi, 'getProtocolDocument').mockResolvedValue({ data: new Blob(['x'], { type: 'application/pdf' }), headers: {} } as never);
  const submit = vi.fn((e: React.FormEvent) => e.preventDefault());
  render(
    <ToastProvider>
      <form onSubmit={submit}>
        <ProtocolViewer documentUrl="/api/documents/1" documentName="care.pdf" onClose={() => {}} />
      </form>
    </ToastProvider>,
  );
  await screen.findByRole('button', { name: /zoom in/i });
  const buttons = screen.getAllByRole('button').filter((button) => button.title !== 'Download document');
  expect(buttons.length).toBeGreaterThanOrEqual(3);
  for (const button of buttons) await userEvent.click(button);
  expect(screen.getByRole('button', { name: 'Download protocol document' })).toHaveAttribute('type', 'button');
  expect(submit).not.toHaveBeenCalled();
});

it('closes on Escape and gives the focus back to what opened it', async () => {
  vi.spyOn(animalsApi, 'getProtocolDocument').mockReturnValue(new Promise(() => {}));
  const Page = () => {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>care.pdf</button>
        {open && <ProtocolViewer documentUrl="/api/documents/1" documentName="care.pdf" onClose={() => setOpen(false)} />}
      </>
    );
  };
  render(<ToastProvider><Page /></ToastProvider>);
  await userEvent.click(screen.getByRole('button', { name: 'care.pdf' }));
  expect(screen.getByRole('dialog')).toHaveFocus();
  await userEvent.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'care.pdf' })).toHaveFocus();
});

it('lets Tab reach the pages, which scroll, and stay in the dialog both ways', async () => {
  Blob.prototype.arrayBuffer = () => Promise.resolve(new ArrayBuffer(0));
  vi.spyOn(animalsApi, 'getProtocolDocument').mockResolvedValue({ data: new Blob(['x'], { type: 'application/pdf' }), headers: {} } as never);
  render(
    <ToastProvider>
      <button type="button">Behind it</button>
      <ProtocolViewer documentUrl="/api/documents/1" documentName="care.pdf" onClose={() => {}} />
    </ToastProvider>,
  );
  await screen.findByRole('button', { name: /zoom in/i });
  const pages = screen.getByRole('region', { name: 'Pages' });
  expect(screen.getByRole('dialog')).toHaveFocus();
  await userEvent.tab({ shift: true });
  expect(pages).toHaveFocus();
  await userEvent.tab();
  expect(screen.getByRole('button', { name: 'Download protocol document' })).toHaveFocus();
  await userEvent.tab({ shift: true });
  expect(pages).toHaveFocus();
});
