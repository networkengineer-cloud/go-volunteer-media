import DOMPurify from 'dompurify';
import mammoth from 'mammoth';

// The text of a Word file. Anyone may have written it, so it is sanitized, and
// stays a DOM fragment from there on: written out and parsed again it could
// become something else.
export async function openWord(blob: Blob): Promise<DocumentFragment> {
  const { value } = await mammoth.convertToHtml({ arrayBuffer: await blob.arrayBuffer() });
  const text = DOMPurify.sanitize(value, { RETURN_DOM_FRAGMENT: true });
  // Its links leave the app, not this page.
  text.querySelectorAll<HTMLAnchorElement>('a[href]:not([href^="#"])').forEach((link) => {
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  });
  return text;
}
