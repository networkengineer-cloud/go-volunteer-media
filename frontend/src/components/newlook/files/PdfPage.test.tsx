import { act, render, waitFor } from '@testing-library/react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { afterEach, expect, it, vi } from 'vitest';
import PdfPage from './PdfPage';

const drawPage = vi.hoisted(() => vi.fn());
vi.mock('./pdf', () => ({ drawPage, freeCanvas: vi.fn() }));

const original = window.IntersectionObserver;
afterEach(() => {
  window.IntersectionObserver = original;
});

it('goes by the last news of whether the page is near', async () => {
  let tell: (isNear: boolean[]) => void;
  window.IntersectionObserver = class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      tell = (isNear) => act(() => callback(isNear.map((isIntersecting) => ({ isIntersecting }))));
    }
    observe() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  drawPage.mockImplementation(async () => ({ elements: [document.createElement('canvas')], ratio: 1 }));
  const { container } = render(<PdfPage pdf={{ numPages: 60 } as PDFDocumentProxy} number={50} width={300} reader={null} />);
  tell!([true, false]);
  await vi.dynamicImportSettled();
  expect(drawPage).not.toHaveBeenCalled();
  tell!([false, true]);
  await waitFor(() => expect(container.querySelector('canvas')).toBeInTheDocument());
  tell!([false]);
  await waitFor(() => expect(container.querySelector('canvas')).not.toBeInTheDocument());
});
