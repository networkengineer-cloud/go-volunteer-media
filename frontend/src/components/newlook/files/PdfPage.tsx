import React, { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';

const LETTER = 11 / 8.5; // until the page's own shape is known
const MAX_PIXELS = 16_000_000; // Safari draws nothing on a larger canvas

interface PdfPageProps {
  pdf: PDFDocumentProxy;
  number: number;
  width: number;
  // What it scrolls in, if that isn't the window.
  scroller?: HTMLElement | null;
}

// One page of a PDF, as sharp as the screen. Pages far from view aren't drawn:
// a phone has no room for all of a long document.
const PdfPage: React.FC<PdfPageProps> = ({ pdf, number, width, scroller = null }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [isNear, setIsNear] = useState(false);
  const [ratio, setRatio] = useState(LETTER);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setIsNear(entry.isIntersecting), {
      root: scroller,
      rootMargin: '100% 0px',
    });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, [scroller]);

  useEffect(() => {
    const holder = ref.current!;
    if (!isNear || width === 0) {
      holder.replaceChildren();
      return;
    }
    let isCurrent = true;
    let task: RenderTask | undefined;
    const draw = async () => {
      const page = await pdf.getPage(number);
      if (!isCurrent) return;
      const actual = page.getViewport({ scale: 1 });
      setRatio(actual.height / actual.width);
      const viewport = page.getViewport({
        scale: Math.min(
          (width * window.devicePixelRatio) / actual.width,
          Math.sqrt(MAX_PIXELS / (actual.width * actual.height)),
        ),
      });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      task = page.render({ canvasContext: canvas.getContext('2d')!, viewport });
      await task.promise;
      // The one before, at another width, stays until this one is ready.
      if (isCurrent) holder.replaceChildren(canvas);
    };
    draw().catch((error) => {
      if (!isCurrent) return;
      console.error(`Failed to draw page ${number}:`, error);
      setFailed(true);
    });
    return () => {
      isCurrent = false;
      task?.cancel();
    };
  }, [pdf, number, width, isNear]);

  return (
    <div
      className="nl-pdf-page"
      style={{ height: width * ratio }}
      data-page={number}
      role="img"
      aria-label={failed ? `Page ${number} can't be shown` : `Page ${number} of ${pdf.numPages}`}
    >
      <div ref={ref} className="nl-pdf-page__canvas" />
      {failed && <span className="nl-pdf-page__failed">Page {number} can't be shown.</span>}
    </div>
  );
};

export default PdfPage;
