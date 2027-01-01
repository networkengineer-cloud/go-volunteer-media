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

it('leaves out what does not come from Word, should mammoth let it through', async () => {
  vi.mocked(mammoth.convertToHtml).mockResolvedValue({
    value:
      '<p style="position:fixed" class="nl-bar">Sign in <strong>again</strong></p>' +
      '<form action="/x"><input name="password" type="password"><button>Go</button></form>' +
      '<input type="checkbox" checked="checked"><img src="https://tracker.test/seen.png"><img alt="Rex" src="data:image/png;base64,AA==">' +
      '<table><tbody><tr><td colspan="2" background="https://tracker.test/seen.png">Cell</td></tr></tbody></table><p id="word-note">Note</p>',
    messages: [],
  });
  const text = html(await openWord({ arrayBuffer: async () => new ArrayBuffer(0) } as Blob));

  expect(mammoth.convertToHtml).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ includeEmbeddedStyleMap: false }));
  expect(text.querySelectorAll('form, button, [style], [class], [background]')).toHaveLength(0);
  expect(text.innerHTML).not.toContain('tracker.test');
  // What Word does have stays.
  expect([...text.querySelectorAll('input')].map(({ type, checked }) => [type, checked])).toEqual([['checkbox', true]]);
  expect(text.querySelector('strong')).toHaveTextContent('again');
  expect(text.querySelector('img')).toHaveAttribute('alt', 'Rex');
  expect(text.querySelector('td')).toHaveAttribute('colspan', '2');
  expect(text.querySelector('#word-note')).toHaveTextContent('Note');
});
