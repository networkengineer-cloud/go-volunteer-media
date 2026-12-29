import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDialog } from '../../../hooks/useDialog';
import { CloseIcon, MinusIcon, PlusIcon } from '../icons';
import { useWidth } from '../useWidth';
import type { FileContent } from './fileContent';
import PdfPage from './PdfPage';
import WordText from './WordText';

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];
const WIDEST = 900; // a page at 100%

interface FullScreenFileProps {
  title: string;
  content: FileContent;
  onClose: () => void;
}

// All of a script or document, over the page.
const FullScreenFile: React.FC<FullScreenFileProps> = ({ title, content, onClose }) => {
  const dialogRef = useDialog(true, onClose);
  const { ref, element: scroller, width } = useWidth();
  const [zoom, setZoom] = useState(1);
  const [page, setPage] = useState(1);
  const pages = content.kind === 'pdf' ? content.pdf.numPages : 0;
  const pageWidth = Math.round(Math.min(width, WIDEST) * zoom);

  // The page in the middle of the screen.
  useEffect(() => {
    if (!scroller || pages === 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        // The last entry of each page, as one can be in the list twice.
        const latest = new Map(entries.map((entry) => [entry.target, entry]));
        const middle = [...latest.values()].find((entry) => entry.isIntersecting);
        if (middle) setPage(Number((middle.target as HTMLElement).dataset.page));
      },
      { root: scroller, rootMargin: '-50% 0px -50% 0px' },
    );
    scroller.querySelectorAll('[data-page]').forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [scroller, pages]);

  // Zooming keeps the middle of the screen in the middle.
  const lastZoom = useRef(zoom);
  useLayoutEffect(() => {
    const by = zoom / lastZoom.current;
    lastZoom.current = zoom;
    if (!scroller || by === 1) return;
    const { clientWidth, clientHeight } = scroller;
    scroller.scrollLeft = (scroller.scrollLeft + clientWidth / 2) * by - clientWidth / 2;
    scroller.scrollTop = (scroller.scrollTop + clientHeight / 2) * by - clientHeight / 2;
  }, [zoom, scroller]);

  const step = (by: number) => ZOOMS[ZOOMS.indexOf(zoom) + by];
  const zoomButton = (label: string, by: number, icon: React.ReactNode) => (
    // Not disabled, or it would lose the focus at the end of the range.
    <button
      type="button"
      className="nl-reader__button"
      aria-label={label}
      aria-disabled={!step(by)}
      onClick={() => step(by) && setZoom(step(by))}
    >
      {icon}
    </button>
  );

  return createPortal(
    <div ref={dialogRef} className="nl-reader nl-page" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
      <div className="nl-reader__bar">
        <button type="button" className="nl-reader__button" aria-label="Close" onClick={onClose}><CloseIcon /></button>
        <div className="nl-reader__title">
          <strong>{title}</strong>
          {pages > 0 && <span className="nl-card__meta">Page {page} of {pages}</span>}
        </div>
        {zoomButton('Zoom out', -1, <MinusIcon />)}
        {zoomButton('Zoom in', 1, <PlusIcon />)}
      </div>
      {/* The tabIndex lets the arrow keys scroll it. */}
      <div ref={ref} className="nl-reader__scroller" tabIndex={0} role="region" aria-label="Pages">
        {content.kind === 'pdf' ? (
          <div className="nl-reader__pages" style={{ width: pageWidth }}>
            {Array.from({ length: pages }, (_, i) => (
              <PdfPage key={i} pdf={content.pdf} number={i + 1} width={pageWidth} reader={scroller} />
            ))}
          </div>
        ) : (
          <div className="nl-reader__text" style={{ fontSize: `${zoom * 16}px` }}><WordText text={content.text} /></div>
        )}
      </div>
    </div>,
    document.body,
  );
};

export default FullScreenFile;
