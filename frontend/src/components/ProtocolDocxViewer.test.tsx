import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ProtocolDocxViewer from './ProtocolDocxViewer';

const parseAsyncMock = vi.fn();
const renderDocumentMock = vi.fn();

vi.mock('docx-preview', () => ({
  parseAsync: (...args: unknown[]) => parseAsyncMock(...args),
  renderDocument: (...args: unknown[]) => renderDocumentMock(...args),
}));

// The page inside the frame, which Testing Library's queries don't look into. Read the
// attributes of what is there with getAttribute: jest-dom refuses elements of another window.
const pageOf = (frame: HTMLElement) => (frame as HTMLIFrameElement).contentDocument!.body;

const docxBlob = () =>
  new Blob(['x'], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });

describe('ProtocolDocxViewer', () => {
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalRAF = globalThis.requestAnimationFrame;
  const originalCAF = globalThis.cancelAnimationFrame;

  beforeEach(() => {
    parseAsyncMock.mockReset().mockResolvedValue({ parts: [] });
    renderDocumentMock.mockReset().mockResolvedValue(undefined);

    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    };
    globalThis.cancelAnimationFrame = vi.fn();
  });

  afterEach(() => {
    globalThis.ResizeObserver = originalResizeObserver;
    globalThis.requestAnimationFrame = originalRAF;
    globalThis.cancelAnimationFrame = originalCAF;
  });

  it('shows loading state while rendering', () => {
    renderDocumentMock.mockImplementation(() => new Promise(() => {}));

    render(<ProtocolDocxViewer blob={new Blob(['x'], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })} />);

    expect(screen.getByText('Converting document...')).toBeInTheDocument();
    expect(screen.queryByRole('document')).not.toBeInTheDocument();
  });

  it('renders and hardens external links', async () => {
    renderDocumentMock.mockImplementation(async (_doc: unknown, container: HTMLElement) => {
      const wrapper = document.createElement('div');
      wrapper.className = 'docx-wrapper';

      const page = document.createElement('section');
      page.className = 'docx';
      // jsdom has no layout: content twice as wide as the page.
      Object.defineProperty(page, 'clientWidth', { value: 500 });
      Object.defineProperty(page, 'scrollWidth', { value: 1000 });

      const link = document.createElement('a');
      link.href = 'https://example.com';
      link.textContent = 'Example';

      page.appendChild(link);
      wrapper.appendChild(page);
      container.appendChild(wrapper);
    });

    render(
      <ProtocolDocxViewer
        blob={new Blob(['x'], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })}
        fileName="protocol.docx"
      />
    );

    await waitFor(() => {
      expect(screen.queryByText('Converting document...')).not.toBeInTheDocument();
    });

    const documentEl = screen.getByRole('document');
    expect(documentEl).toHaveAttribute('aria-label', 'protocol.docx');

    const anchor = pageOf(documentEl).querySelector('a[href]');
    expect(anchor).toBeTruthy();
    expect(anchor?.getAttribute('target')).toBe('_blank');
    expect(anchor?.getAttribute('rel')).toBe('noopener noreferrer');

    const page = pageOf(documentEl).querySelector<HTMLElement>('.docx-wrapper > section.docx');
    expect(page?.style.width).toBe('1000px');
    expect(page?.style.zoom).toBe('0.5');
  });

  it('shows an error message when rendering fails', async () => {
    renderDocumentMock.mockRejectedValueOnce(new Error('boom'));

    render(<ProtocolDocxViewer blob={new Blob(['x'], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })} />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to display DOCX document');
  });

  it('disconnects ResizeObserver on unmount when available', async () => {
    const disconnect = vi.fn();
    const observe = vi.fn();

    globalThis.ResizeObserver = class MockResizeObserver {
      observe = observe;
      disconnect = disconnect;
      unobserve = vi.fn();
    } as unknown as typeof ResizeObserver;

    const { unmount } = render(
      <ProtocolDocxViewer blob={new Blob(['x'], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })} />
    );

    await waitFor(() => {
      expect(renderDocumentMock).toHaveBeenCalled();
    });

    unmount();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('does not render embedded HTML parts (altChunk)', async () => {
    const doc = { parts: [] };
    parseAsyncMock.mockResolvedValue(doc);

    render(<ProtocolDocxViewer blob={docxBlob()} />);

    await screen.findByRole('document');
    expect(renderDocumentMock).toHaveBeenCalledTimes(1);
    expect(renderDocumentMock.mock.calls[0][0]).toBe(doc);
    expect(renderDocumentMock.mock.calls[0][3]).toMatchObject({ renderAltChunks: false });
  });

  describe('links in the document', () => {
    const renderLink = async (href: string) => {
      renderDocumentMock.mockImplementation(async (_doc: unknown, container: HTMLElement) => {
        const link = document.createElement('a');
        link.setAttribute('href', href);
        link.textContent = 'a link';
        container.appendChild(link);
      });

      render(<ProtocolDocxViewer blob={docxBlob()} />);

      return within(pageOf(await screen.findByRole('document'))).getByText('a link');
    };

    it.each([
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      ' java\n\tscript:alert(1)',
      'vbscript:msgbox(1)',
      'data:text/html,<script>alert(1)</script>',
      // These would replace the document in the frame.
      'about:blank',
      'about:srcdoc',
      'blob:https://127.0.0.1/0',
    ])('removes the href of an unsafe link: %j', async (href) => {
      expect((await renderLink(href)).getAttribute('href')).toBeNull();
    });

    it.each([
      'https://127.0.0.1/care',
      'mailto:staff@[127.0.0.1]',
      'tel:+15550100',
      'sms:+15550100',
      'ftp://127.0.0.1/care.docx',
      'ms-word:ofe|u|https://127.0.0.1/care.docx',
      'http://[', // The browser can't parse this one.
    ])('keeps the href of any other link, and opens it outside the frame: %j', async (href) => {
      const link = await renderLink(href);
      expect(link.getAttribute('href')).toBe(href);
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    });

    it('points a link to a place in the document at the page in the frame', async () => {
      const link = await renderLink('#feeding');
      expect(link.getAttribute('href')).toBe('about:srcdoc#feeding');
      expect(link.getAttribute('target')).toBeNull();
    });

    it('removes the href of a link without a target', async () => {
      expect((await renderLink('')).getAttribute('href')).toBeNull();
    });

    it.each([
      'http://127.0.0.1/care',
      'HTTPS://127.0.0.1/care',
      '//127.0.0.1/care',
      ' ht\ntps://127.0.0.1/care',
      '\\\\127.0.0.1/care',
      '/groups/1',
    ])('opens a web link in a new tab: %j', async (href) => {
      const link = await renderLink(href);
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    });
  });

  it('keeps the shape that the document gives a picture', async () => {
    renderDocumentMock.mockImplementation(async (_doc: unknown, container: HTMLElement) => {
      container.innerHTML = '<img style="width: 360pt; height: 216pt"><img>';
    });

    render(<ProtocolDocxViewer blob={docxBlob()} />);

    const pictures = pageOf(await screen.findByRole('document')).querySelectorAll('img');
    expect(Array.from(pictures, (picture) => picture.style.aspectRatio)).toEqual(['360 / 216', '']);
  });

  it('renders into a frame that cannot run scripts, and nothing outside it', async () => {
    renderDocumentMock.mockImplementation(async (_doc: unknown, container: HTMLElement) => {
      container.innerHTML = '<style>.protocol-viewer-close { display: none }</style><p>Care</p>';
    });

    const { container } = render(<ProtocolDocxViewer blob={docxBlob()} />);

    const frame = await screen.findByRole('document');
    expect(frame.getAttribute('sandbox')!.split(' ').sort()).toEqual([
      'allow-popups',
      'allow-popups-to-escape-sandbox',
      'allow-same-origin',
    ]);
    expect(within(pageOf(frame)).getByText('Care').tagName).toBe('P');
    expect(container.querySelector('style, p')).toBeNull();
  });

  it('passes on Escape from the document, and no other key', async () => {
    const onKeyDown = vi.fn();
    document.addEventListener('keydown', onKeyDown);
    render(<ProtocolDocxViewer blob={docxBlob()} />);
    const page = pageOf(await screen.findByRole('document'));

    fireEvent.keyDown(page, { key: 'a' });
    fireEvent.keyDown(page, { key: 'Escape' });

    document.removeEventListener('keydown', onKeyDown);
    expect(onKeyDown.mock.calls.map(([e]) => e.key)).toEqual(['Escape']);
  });

  it('keeps the document inert until its links have been checked', async () => {
    let finishRender = () => {};
    renderDocumentMock.mockImplementation(
      () => new Promise<void>((resolve) => { finishRender = resolve; })
    );

    const { container } = render(<ProtocolDocxViewer blob={docxBlob()} />);
    const content = container.querySelector('.protocol-docx-content');

    await waitFor(() => {
      expect(renderDocumentMock).toHaveBeenCalled();
    });
    expect(content).toHaveAttribute('inert');

    finishRender();
    await waitFor(() => {
      expect(content).not.toHaveAttribute('inert');
    });
  });

  it('replaces symbol codes that are not hex, in every rendered part', async () => {
    const markup = '41;<img src=x onerror=alert(1)>';
    const body = { children: [{ children: [{ char: markup }] }] };
    const header = { children: [{ char: markup }] };
    const note = { children: [{ char: markup }] };
    parseAsyncMock.mockResolvedValue({
      parts: [{ body }, { rootElement: header }, { notes: [note] }, {}],
    });

    render(<ProtocolDocxViewer blob={docxBlob()} />);

    await screen.findByRole('document');
    expect(renderDocumentMock.mock.calls[0][0]).toEqual({
      parts: [
        { body: { children: [{ children: [{ char: 'FFFD' }] }] } },
        { rootElement: { children: [{ char: 'FFFD' }] } },
        { notes: [{ children: [{ char: 'FFFD' }] }] },
        {},
      ],
    });
  });

  it.each(['F0B7', 'f0b7', '0000F0B7', '', null])('leaves a harmless symbol code alone: %j', async (char) => {
    parseAsyncMock.mockResolvedValue({ parts: [{ body: { children: [{ char }] } }] });

    render(<ProtocolDocxViewer blob={docxBlob()} />);

    await screen.findByRole('document');
    expect(renderDocumentMock.mock.calls[0][0]).toEqual({ parts: [{ body: { children: [{ char }] } }] });
  });

  it('does not render when it is unmounted before parsing finishes', async () => {
    let finishParse: (doc: unknown) => void = () => {};
    const parsed = new Promise((resolve) => { finishParse = resolve; });
    parseAsyncMock.mockReturnValue(parsed);

    const { unmount } = render(<ProtocolDocxViewer blob={docxBlob()} />);
    unmount();
    finishParse({ parts: [] });
    await parsed;
    await Promise.resolve();

    expect(renderDocumentMock).not.toHaveBeenCalled();
  });
});
