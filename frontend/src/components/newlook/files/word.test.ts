import { expect, it, vi } from 'vitest';
import mammoth from 'mammoth';
import { openWord } from './word';

vi.mock('mammoth', () => ({ default: { convertToHtml: vi.fn() } }));

const html = (text: DocumentFragment) => {
  const div = document.createElement('div');
  div.append(text);
  return div;
};

it('leaves out what could run, and opens links outside the app', async () => {
  vi.mocked(mammoth.convertToHtml).mockResolvedValue({
    value:
      '<p onclick="alert(1)">Read <a href="https://example.com">this</a>, <a href="javascript:alert(1)">not this</a> and <a href="#note">the note</a></p>' +
      '<img src="x" onerror="alert(1)"><script>alert(1)</script>',
    messages: [],
  });
  const text = html(await openWord({ arrayBuffer: async () => new ArrayBuffer(0) } as Blob));

  expect(text.innerHTML).not.toMatch(/script|onclick|onerror/);
  const [out, bad, note] = text.querySelectorAll('a');
  expect(out).toHaveAttribute('rel', 'noopener noreferrer');
  expect(out).toHaveAttribute('target', '_blank');
  expect(bad).not.toHaveAttribute('href');
  expect(note).not.toHaveAttribute('target');
});
