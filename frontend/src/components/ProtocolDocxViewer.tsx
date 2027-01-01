import React, { useEffect, useMemo, useState } from 'react';
import {
  parseAsync,
  renderDocument as renderParsedDocument,
  type WordDocument,
  type WordElement,
} from 'docx-preview';
import pageCss from './ProtocolDocxPage.css?inline';
import './ProtocolDocxViewer.css';

// A DOCX is untrusted: volunteers upload it, and docx-preview renders it without
// sanitizing it. The document's own CSS reaches everything on the page it is on, so
// it gets a page of its own, in a frame.

// Never add `allow-scripts`: with `allow-same-origin`, which this component needs to
// fill the frame, the document's scripts could do all that the app's can.
// The popups are the links, which open as ordinary tabs.
const SANDBOX = 'allow-same-origin allow-popups allow-popups-to-escape-sandbox';

// The policy also keeps the document's CSS from loading anything from elsewhere.
const EMPTY_PAGE = `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">
<style>${pageCss}</style>`;

// Link schemes that can run script or carry their own markup, or that would put
// another page in the document's place.
const UNSAFE_LINK_PROTOCOLS = ['javascript:', 'vbscript:', 'data:', 'about:', 'blob:'];

// docx-preview writes a symbol's `char` (the raw w:sym attribute) into innerHTML.
// Hex digits are the only valid value; anything else could be markup, so show
// U+FFFD in its place.
const HEX_CHAR_CODE = /^[0-9a-f]+$/i;

const neutralizeSymbols = (element: WordElement) => {
  if (element.char && !HEX_CHAR_CODE.test(element.char)) {
    element.char = 'FFFD';
  }
  element.children?.forEach((child) => neutralizeSymbols(child));
};

const neutralizeDocumentSymbols = (doc: WordDocument) => {
  for (const part of doc.parts) {
    // Main document, header or footer, footnotes or endnotes.
    if (part.body) neutralizeSymbols(part.body);
    if (part.rootElement) neutralizeSymbols(part.rootElement);
    part.notes?.forEach((note) => neutralizeSymbols(note));
  }
};

const checkLinks = (page: Document) => {
  page.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((link) => {
    // `protocol` is the scheme as the browser parsed it, so odd case or
    // embedded whitespace in the raw href can't hide it.
    if (UNSAFE_LINK_PROTOCOLS.includes(link.protocol)) {
      link.removeAttribute('href');
      return;
    }

    const href = link.getAttribute('href');
    if (!href) {
      // What docx-preview makes of a link without a target. It would open the portal.
      link.removeAttribute('href');
    } else if (href.startsWith('#')) {
      // A place in the document. By itself that is relative to the portal's address,
      // which would load the portal in the frame.
      link.setAttribute('href', `about:srcdoc${href}`);
    } else {
      // Everything else leaves the document, so it must leave the frame: a web page
      // would show in it, and the portal's policy turns the frame blank for the rest,
      // such as an email address or a phone number.
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
    }
  });
};

// Lets ProtocolDocxPage.css shrink a picture without changing its shape, which is the
// one that the document gives it. A cropped picture's file has another.
const keepPictureShapes = (page: Document) => {
  page.querySelectorAll('img').forEach(({ style }) => {
    const [width, height] = [parseFloat(style.width), parseFloat(style.height)];
    if (width > 0 && height > 0) style.aspectRatio = `${width} / ${height}`;
  });
};

// Scales a page down until its widest content fits. It is as wide as the frame, but a
// table, for one, can be wider, and a page cuts off what sticks out. Each page has its
// own scale, so that a wide one doesn't make the text on the others tiny.
const fitToWidth = (container: HTMLElement) => {
  const pages = [...container.querySelectorAll<HTMLElement>('.docx-wrapper > section.docx')];
  // Reset to measure accurately. All pages are measured before any changes, so that the
  // browser lays out a long document once.
  pages.forEach(({ style }) => {
    style.width = '';
    style.zoom = '';
  });
  const sizes = pages.map((page) => ({
    available: page.clientWidth,
    content: page.scrollWidth,
    margin: parseFloat(getComputedStyle(page).paddingRight) || 0,
  }));
  pages.forEach(({ style }, i) => {
    const { available, content, margin } = sizes[i];
    if (!available || content <= available) return;
    const needed = content + margin;
    style.width = `${needed}px`;
    style.zoom = `${Math.max(0.1, available / needed)}`;
  });
};

interface ProtocolDocxViewerProps {
  blob: Blob;
  fileName?: string;
}

const ProtocolDocxViewer: React.FC<ProtocolDocxViewerProps> = ({ blob, fileName }) => {
  // Set once the frame's own empty page is there to render into.
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // By the keyboard. CSS can't tell: a frame never matches :focus.
  const [focused, setFocused] = useState(false);

  // Ensure a fresh frame per blob render.
  // `docx-preview` imperatively renders into a provided element; by remounting the
  // frame we avoid manual DOM clearing (`innerHTML = ''`) and any accidental
  // cross-render state.
  const containerKey = useMemo(() => {
    const nonce = Math.random().toString(36).slice(2);
    return `docx-${Date.now()}-${nonce}`;
  }, [blob]);

  useEffect(() => {
    let cancelled = false;

    // A frame that a newer one replaced has no document any more.
    const page = frame?.contentDocument;
    if (!frame || !page) return;
    const container = page.body;

    let resizeObserver: ResizeObserver | null = null;
    let rafId: number | null = null;

    const applyFitToWidth = () => {
      try {
        fitToWidth(container);
      } catch (err) {
        // Best-effort: sizing issues should not fail rendering.
        console.warn('DOCX fit-to-width failed:', err);
      }
    };

    // A key pressed in the frame stays in the frame. Pass on what the dialog around
    // it needs: Escape, which closes it, and a Tab that would leave the document, which
    // it may send elsewhere. Safari may not run this listener
    // (https://bugs.webkit.org/show_bug.cgi?id=218086).
    let clicked = false;
    const isAfterLinks = () => {
      // Tab skips hidden ones.
      const links = [...page.querySelectorAll('a[href]')].filter((link) => link.getClientRects().length > 0);
      const lastLink = links.pop();
      if (!lastLink || page.activeElement === lastLink) return true;
      // After a click, Tab goes on from there.
      const caret = page.getSelection()?.anchorNode;
      return clicked && !!caret && !links.includes(page.activeElement!) &&
        (lastLink.compareDocumentPosition(caret) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 && !lastLink.contains(caret);
    };
    const passOnKeys = (e: KeyboardEvent) => {
      const leaves = e.key === 'Tab' && !e.shiftKey && isAfterLinks();
      if (e.key !== 'Escape' && !leaves) return;
      const passedOn = new KeyboardEvent('keydown', { key: e.key, bubbles: true, cancelable: true });
      if (!frame.dispatchEvent(passedOn)) e.preventDefault();
    };
    page.addEventListener('keydown', passOnKeys);

    // Clicked until a Tab brings someone back: switching windows also gives the frame
    // the focus. A click does so after the button goes down.
    const onMouseDown = () => {
      clicked = true;
      setFocused(false);
    };
    const onFocus = () => setFocused(!clicked);
    const onBlur = () => setFocused(false);
    const onKeyOutside = (e: KeyboardEvent) => {
      if (e.key === 'Tab') clicked = false;
    };
    document.addEventListener('keydown', onKeyOutside, true);
    const view = page.defaultView;
    page.addEventListener('mousedown', onMouseDown);
    view?.addEventListener('focus', onFocus);
    view?.addEventListener('blur', onBlur);

    const renderDocument = async () => {
      try {
        setLoading(true);
        setError(null);

        // Render the DOCX using docx-preview library
        // Pass partial options - all missing properties use defaults
        const options = {
          className: 'docx', // fitToWidth and ProtocolDocxPage.css count on it
          inWrapper: true,
          ignoreWidth: true, // Allow width to be responsive
          ignoreHeight: false,
          ignoreFonts: false,
          breakPages: true,
          ignoreLastRenderedPageBreak: true,
          experimental: false,
          trimXmlDeclaration: true,
          debug: false,
          useBase64URL: true,
          // An altChunk is raw HTML that would run in an iframe with our origin.
          renderAltChunks: false,
        };
        const doc = await parseAsync(blob, options);

        // A cancelled run must not render over links a later run has cleaned.
        if (cancelled) return;

        neutralizeDocumentSymbols(doc);
        await renderParsedDocument(doc, container, undefined, options);

        if (cancelled) return;

        checkLinks(page);
        keepPictureShapes(page);

        // Fit the rendered page(s) to the current viewport width.
        // Use rAF to ensure layout is complete before measurement.
        rafId = requestAnimationFrame(() => {
          applyFitToWidth();
          // The document's own fonts load once its text shows, and can be wider.
          void page.fonts?.ready.then(() => {
            if (!cancelled) applyFitToWidth();
          });
        });

        setLoading(false);
      } catch (err) {
        console.error('Failed to render DOCX:', err);
        if (!cancelled) {
          setError('Failed to display DOCX document. The file may be corrupted or in an unsupported format.');
          setLoading(false);
        }
      }
    };

    renderDocument();

    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(applyFitToWidth);
      resizeObserver.observe(frame);
    }

    return () => {
      cancelled = true;
      if (rafId != null) cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      page.removeEventListener('keydown', passOnKeys);
      document.removeEventListener('keydown', onKeyOutside, true);
      page.removeEventListener('mousedown', onMouseDown);
      view?.removeEventListener('focus', onFocus);
      view?.removeEventListener('blur', onBlur);
    };
  }, [blob, frame]);

  if (error) {
    return (
      <div className="protocol-docx-error" role="alert">
        <p>{error}</p>
      </div>
    );
  }

  return (
    <div className={`protocol-docx-viewer ${focused ? 'protocol-docx-viewer--focused' : ''}`}>
      {loading && (
        <div className="protocol-docx-loading">
          <span className="loading-spinner" aria-label="Loading DOCX document"></span>
          <p>Converting document...</p>
        </div>
      )}
      <iframe
        key={containerKey}
        className="protocol-docx-content"
        sandbox={SANDBOX}
        srcDoc={EMPTY_PAGE}
        onLoad={(e) => setFrame(e.currentTarget)}
        role="document"
        title={fileName || 'Protocol document content'}
        aria-label={fileName || 'Protocol document content'}
        style={{ display: loading ? 'none' : 'block' }}
        // Its links can't be clicked until they have been checked.
        inert={loading}
        // So that the dialog around it counts it as a Tab stop: the keyboard scrolls it.
        tabIndex={loading ? -1 : 0}
      />
    </div>
  );
};

export default ProtocolDocxViewer;
