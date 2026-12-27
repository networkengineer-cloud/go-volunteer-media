import React, { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';

const LETTER = 11 / 8.5; // until the page's own shape is known

// Loaded already, as the PDF was opened with it.
const pdfTools = () => import('./pdf');

interface PdfPageProps {
  pdf: PDFDocumentProxy;
  number: number;
  width: number;
  // What it scrolls in, to read it there. Without one it is only a picture.
  reader?: HTMLElement | null;
}

const clear = (holder: HTMLElement) => {
  const canvases = [...holder.querySelectorAll('canvas')];
  holder.replaceChildren();
  if (canvases.length > 0) void pdfTools().then(({ freeCanvas }) => canvases.forEach(freeCanvas));
};

// One page of a PDF. Pages far from view aren't drawn: a phone has no room for
// all of a long document.
const PdfPage: React.FC<PdfPageProps> = ({ pdf, number, width, reader }) => {
  const isReadable = reader !== undefined;
  const ref = useRef<HTMLDivElement>(null);
  const [isNear, setIsNear] = useState(false);
  const [ratio, setRatio] = useState(LETTER);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const holder = ref.current!;
    // Before the width is known no page has a height, so all are near. That can
    // come in the same call as the news that this one isn't: the last one counts.
    const observer = new IntersectionObserver((entries) => setIsNear(entries.at(-1)!.isIntersecting), {
      root: reader,
      rootMargin: '100% 0px',
    });
    observer.observe(holder);
    return () => {
      observer.disconnect();
      clear(holder);
    };
  }, [reader]);

  useEffect(() => {
    const holder = ref.current!;
    if (!isNear || width === 0) {
      clear(holder);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    pdfTools()
      .then(({ drawPage }) => drawPage(pdf, number, { width, isReadable, signal }))
      .then((page) => {
        // The one before, at another width, stayed until this one was ready.
        clear(holder);
        holder.append(...page.elements);
        setRatio(page.ratio);
        setFailed(false);
      })
      .catch((error) => {
        if (signal.aborted) return;
        console.error(`Failed to draw page ${number}:`, error);
        setFailed(true);
      });
    return () => controller.abort();
  }, [pdf, number, width, isNear, isReadable]);

  return (
    <div
      className="nl-pdf-page"
      style={{ height: width * ratio }}
      data-page={number}
      role={isReadable ? 'group' : 'img'}
      aria-label={`Page ${number} of ${pdf.numPages}`}
    >
      <div ref={ref} className="nl-pdf-page__holder" />
      {failed && <span className="nl-pdf-page__failed">Page {number} can't be shown.</span>}
    </div>
  );
};

export default PdfPage;
