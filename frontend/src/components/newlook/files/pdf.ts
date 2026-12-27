import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy, PageViewport } from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = worker;

const MAX_PIXELS = 16_000_000; // Safari draws nothing on a larger canvas

export async function openPdf(blob: Blob): Promise<PDFDocumentProxy> {
  const task = pdfjs.getDocument({ data: await blob.arrayBuffer() });
  try {
    return await task.promise;
  } catch (error) {
    void task.destroy(); // its worker stays otherwise
    throw error;
  }
}

// Safari keeps the memory of a canvas that is only taken off the page, until it
// has none left.
export const freeCanvas = (canvas: HTMLCanvasElement) => {
  canvas.width = 0;
  canvas.height = 0;
};

// The page's text, see-through on top of its picture: to select, to search in
// the browser, and for screen readers.
async function textOf(page: PDFPageProxy, viewport: PageViewport) {
  const container = document.createElement('div');
  container.className = 'nl-pdf-page__text';
  container.style.setProperty('--scale-factor', String(viewport.scale));
  await new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container, viewport }).render();
  return container;
}

async function linksOf(page: PDFPageProxy, viewport: PageViewport) {
  // pdf.js gives a url only to links that are safe to open, not to a script.
  const annotations: { subtype: string; url?: string; rect: number[] }[] = await page.getAnnotations();
  return annotations.flatMap(({ subtype, url, rect }) => {
    if (subtype !== 'Link' || !url) return [];
    const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(rect);
    // Within the page: the file could put it over everything else.
    const left = Math.max(0, Math.min(x1, x2));
    const top = Math.max(0, Math.min(y1, y2));
    const width = Math.min(viewport.width, Math.max(x1, x2)) - left;
    const height = Math.min(viewport.height, Math.max(y1, y2)) - top;
    if (!(width > 0 && height > 0)) return [];
    const link = document.createElement('a');
    link.className = 'nl-pdf-page__link';
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.setAttribute('aria-label', url);
    Object.assign(link.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
    return [link];
  });
}

interface DrawOptions {
  width: number;
  // With the text and links, or only the picture.
  isReadable: boolean;
  signal: AbortSignal;
}

// One page, as sharp as the screen.
export async function drawPage(pdf: PDFDocumentProxy, number: number, { width, isReadable, signal }: DrawOptions) {
  const page = await pdf.getPage(number);
  signal.throwIfAborted();
  const actual = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: width / actual.width });
  const sharp = page.getViewport({
    scale: Math.min(viewport.scale * window.devicePixelRatio, Math.sqrt(MAX_PIXELS / (actual.width * actual.height))),
  });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(sharp.width);
  canvas.height = Math.floor(sharp.height);
  try {
    const task = page.render({ canvasContext: canvas.getContext('2d')!, viewport: sharp });
    signal.addEventListener('abort', () => task.cancel());
    await task.promise;
    const extras = isReadable
      ? await Promise.all([textOf(page, viewport), linksOf(page, viewport)]).catch((error) => {
          console.error(`Failed to read the text of page ${number}:`, error);
          return [];
        })
      : [];
    signal.throwIfAborted();
    return { elements: [canvas, ...extras.flat()], ratio: actual.height / actual.width };
  } catch (error) {
    freeCanvas(canvas);
    throw error;
  }
}
