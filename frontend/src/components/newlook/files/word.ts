import DOMPurify from 'dompurify';
import mammoth from 'mammoth';

// What mammoth makes of a Word file, and nothing else.
const ALLOWED_TAGS = [
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'strong', 'em', 's', 'sub', 'sup', 'br', 'a', 'img', 'input',
];
const ALLOWED_ATTR = ['href', 'id', 'src', 'alt', 'colspan', 'rowspan', 'type', 'checked'];

// The text of a Word file, in both looks. Anyone may have written it, so it is
// sanitized, and stays a DOM fragment from there on: written out and parsed
// again it could become something else.
export async function openWord(blob: Blob): Promise<DocumentFragment> {
  const { value } = await mammoth.convertToHtml(
    { arrayBuffer: await blob.arrayBuffer() },
    {
      idPrefix: 'word-', // so that none is an id of the app
      // A file can bring rules of its own for the HTML, with any element, id and style.
      includeEmbeddedStyleMap: false,
    },
  );
  const text = DOMPurify.sanitize(value, { ALLOWED_TAGS, ALLOWED_ATTR, ALLOW_DATA_ATTR: false, RETURN_DOM_FRAGMENT: true });
  // Word has checkboxes, and no other fields come from it.
  text.querySelectorAll('input:not([type="checkbox"])').forEach((field) => field.remove());
  // Its pictures are in the file. One from elsewhere would tell who opens it.
  text.querySelectorAll('img:not([src^="data:"])').forEach((picture) => picture.remove());
  // Its links leave the app, not this page.
  text.querySelectorAll<HTMLAnchorElement>('a[href]:not([href^="#"])').forEach((link) => {
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  });
  return text;
}
