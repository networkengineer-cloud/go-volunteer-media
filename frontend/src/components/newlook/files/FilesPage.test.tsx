import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { ToastProvider } from '../../../contexts/ToastContext';
import type { GroupFile } from './fileLists';
import { SCRIPTS } from './fileLists';
import FilesPage from './FilesPage';
import * as opening from './fileContent';

vi.mock('../../../hooks/useShelterTimeZone', () => ({ useShelterTimeZone: () => 'America/Chicago' }));
vi.mock('./fileContent', () => ({ openFile: vi.fn(), closeFile: vi.fn(), saveFile: vi.fn() }));

const file = (id: number, title: string, more: Partial<GroupFile> = {}) =>
  ({
    id, title, description: '', order_index: 0, file_url: `/api/files/${id}.pdf`, file_name: `${id}.pdf`, file_size: 2_516_582,
    created_at: '2026-12-02T18:00:00Z', ...more,
  }) as GroupFile;
const files = [
  file(1, 'Leash handling', { description: 'How to hold it' }),
  file(2, 'Muzzle training', { file_name: 'muzzle.docx' }),
];

const load = vi.fn();
const create = vi.fn();
const update = vi.fn();
const remove = vi.fn();
const scripts = { ...SCRIPTS, load, create, update, remove };

const wordText = () => {
  const text = document.createDocumentFragment();
  text.append('Walk up slowly');
  return text;
};
const lostAnswer = Object.assign(new Error('Network Error'), { isAxiosError: true });
const refused = Object.assign(new Error('400'), { isAxiosError: true, response: { status: 400, data: { error: 'title is too long' } } });

const Address = () => {
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="address">{useLocation().search}</output>
      <button onClick={() => navigate(-1)}>Back</button>
    </>
  );
};
const address = () => screen.getByTestId('address').textContent;
const renderPage = ({ search = '', canManage = true, kind = scripts } = {}) =>
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={[`/groups/7?view=${kind.view}${search}`]}>
        <FilesPage kind={kind} groupId={7} canManage={canManage} />
        <Address />
      </MemoryRouter>
    </ToastProvider>,
  );
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const pick = (picked: File) => fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [picked] } });
const sent = (form: FormData) => Object.fromEntries([...form].map(([name, value]) => [name, value instanceof File ? value.name : value]));

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  [load, create, update, remove].forEach((mock) => mock.mockReset().mockResolvedValue({}));
  load.mockResolvedValue({ data: files });
  vi.mocked(opening.saveFile).mockReset();
  vi.mocked(opening.openFile).mockReset().mockResolvedValue({ blob: new Blob(), content: { kind: 'word', text: wordText() } });
});

describe('the list', () => {
  it('shows what each one is, and finds them by title and description', async () => {
    const user = userEvent.setup();
    renderPage({ canManage: false });
    const rows = await screen.findAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual(['Leash handlingHow to hold itPDF', 'Muzzle trainingWord']);
    expect(screen.getByText('2 scripts')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add a script' })).not.toBeInTheDocument();

    await user.type(screen.getByRole('searchbox', { name: 'Search scripts' }), 'HOLD');
    expect(screen.getByText('1 of 2 scripts')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    await user.type(screen.getByRole('searchbox'), 'x');
    expect(screen.getByText('No scripts match “HOLDx”.')).toBeInTheDocument();
  });

  it('says so when there are none, and when they could not be loaded', async () => {
    const user = userEvent.setup();
    load.mockRejectedValueOnce(lostAnswer).mockResolvedValue({ data: null });
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the scripts.");
    await user.click(button('Try again'));
    expect(await screen.findByText('No scripts in this group yet.')).toBeInTheDocument();
  });

  it('keeps the search and the place after Back from an open one', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByRole('searchbox'), 'leash');
    vi.stubGlobal('scrollY', 640);
    await user.click(screen.getByRole('link', { name: 'Leash handling' }));
    expect(address()).toBe('?view=protocols&file=1');
    expect(await screen.findByRole('heading', { name: 'Leash handling' })).toBeInTheDocument();
    await user.click(button('Back'));
    expect(screen.getByRole('searchbox')).toHaveValue('leash');
    expect(window.scrollTo).toHaveBeenLastCalledWith(0, 640);
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe('an open one', () => {
  it('can be read, full screen and downloaded, and changed by admins only', async () => {
    const user = userEvent.setup();
    renderPage({ search: '&file=1', canManage: false });
    expect(await screen.findByText('Walk up slowly')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit|Delete/ })).not.toBeInTheDocument();
    await user.click(button('Download'));
    expect(opening.saveFile).toHaveBeenCalledWith(expect.any(Blob), '1.pdf');

    await user.click(button('Open full screen'));
    const reader = screen.getByRole('dialog', { name: 'Leash handling' });
    expect(within(reader).getByText('Walk up slowly')).toBeInTheDocument();
    for (let i = 0; i < 9; i++) await user.click(button('Zoom in'));
    expect(button('Zoom in')).toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(button('Open full screen')).toHaveFocus();
  });

  it('can still be downloaded when it cannot be shown', async () => {
    vi.mocked(opening.openFile).mockResolvedValue({ blob: new Blob(), content: null });
    renderPage({ search: '&file=1' });
    expect(await screen.findByText(/can't be shown here/)).toBeInTheDocument();
    expect(button('Download')).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Open full screen' })).not.toBeInTheDocument();
  });

  it('offers another try when the file does not load', async () => {
    const user = userEvent.setup();
    vi.mocked(opening.openFile).mockRejectedValueOnce(lostAnswer);
    renderPage({ search: '&file=1' });
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Walk up slowly')).toBeInTheDocument();
  });

  it.each(['99', 'abc'])('leads to the list when there is no %s', async (id) => {
    const user = userEvent.setup();
    renderPage({ search: `&file=${id}` });
    await user.click(await screen.findByRole('link', { name: 'See all scripts' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('follows a link in the text to the same copy of it', async () => {
    const user = userEvent.setup();
    const text = document.createDocumentFragment();
    const chapter = document.createElement('h2');
    chapter.id = 'word-one';
    chapter.textContent = 'Chapter one';
    const link = document.createElement('a');
    link.href = '#word-one';
    link.textContent = 'Go';
    text.append(link, chapter);
    vi.mocked(opening.openFile).mockResolvedValue({ blob: new Blob(), content: { kind: 'word', text } });
    const scrolled = vi.fn(function (this: Element) { return this; });
    Element.prototype.scrollIntoView = scrolled;
    renderPage({ search: '&file=1' });
    await user.click(await screen.findByRole('button', { name: 'Open full screen' }));
    const reader = within(screen.getByRole('dialog'));
    await user.click(reader.getByRole('link', { name: 'Go' }));
    expect(scrolled.mock.results.map(({ value }) => value)).toEqual([reader.getByText('Chapter one')]);
  });

  it('is gone too when someone else deleted it', async () => {
    const user = userEvent.setup();
    remove.mockRejectedValue(Object.assign(new Error('404'), { isAxiosError: true, response: { status: 404, data: { error: 'Script not found' } } }));
    renderPage({ search: '&file=1' });
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(address()).toBe('?view=protocols'));
  });

  it('looks again whether it is there when the answer to Delete got lost', async () => {
    const user = userEvent.setup();
    remove.mockRejectedValue(lostAnswer);
    load.mockResolvedValueOnce({ data: files }).mockResolvedValue({ data: [files[1]] });
    renderPage({ search: '&file=1' });
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText(/This script isn't here/)).toBeInTheDocument();
    expect(screen.getByText(/may be deleted or not/)).toBeInTheDocument();
  });

  it('is deleted after a question, and gone from the list at once', async () => {
    const user = userEvent.setup();
    load.mockResolvedValueOnce({ data: files }).mockReturnValue(new Promise(() => {}));
    remove.mockRejectedValueOnce(refused);
    renderPage();
    await user.click(await screen.findByRole('link', { name: 'Leash handling' }));
    await user.click(button('Delete'));
    const sheet = screen.getByRole('dialog', { name: 'Delete this script?' });
    expect(sheet).toHaveTextContent('takes it off every animal that uses it');
    expect(remove).not.toHaveBeenCalled();

    await user.click(within(sheet).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('title is too long')).toBeInTheDocument();
    expect(sheet).toBeInTheDocument();
    await user.click(within(sheet).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(address()).toBe('?view=protocols'));
    expect(remove).toHaveBeenLastCalledWith(7, 1);
    expect(screen.queryByRole('link', { name: 'Leash handling' })).not.toBeInTheDocument();
    expect(screen.getByText('1 script')).toBeInTheDocument();
  });
});

describe('the sheet', () => {
  const openSheet = async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Add a script' }));
    return user;
  };

  it('says what is missing or wrong before it sends anything', async () => {
    const user = await openSheet();
    await user.click(button('Add script'));
    expect(screen.getByRole('alert')).toHaveTextContent('Give it a title');
    expect(screen.getByRole('textbox', { name: /^Title/ })).toHaveFocus();
    await user.type(screen.getByRole('textbox', { name: /^Title/ }), 'Intros');
    await user.click(button('Add script'));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a file.');

    pick(new File(['x'], 'sheet.xlsx'));
    expect(screen.getByRole('alert')).toHaveTextContent('Pick a PDF or Word (DOCX) file.');
    const big = new File(['x'], 'big.pdf');
    Object.defineProperty(big, 'size', { value: 20 * 1024 * 1024 + 1 });
    pick(big);
    expect(screen.getByRole('alert')).toHaveTextContent('20 MB at most');

    pick(new File(['x'], 'intros.PDF'));
    await user.clear(screen.getByRole('textbox', { name: 'Place in the list' }));
    await user.click(button('Add script'));
    expect(screen.getByRole('alert')).toHaveTextContent('Use a whole number');
    expect(create).not.toHaveBeenCalled();
  });

  it('adds one after the others', async () => {
    load.mockResolvedValue({ data: [file(1, 'One', { order_index: 6 }), file(2, 'Two')] });
    const user = await openSheet();
    await user.type(screen.getByRole('textbox', { name: /^Title/ }), ' Intros ');
    pick(new File(['x'], 'intros.pdf'));
    await user.click(button('Add script'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(create.mock.calls[0][0]).toBe(7);
    expect(sent(create.mock.calls[0][1])).toEqual({ title: 'Intros', description: '', order_index: '7', file: 'intros.pdf' });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('keeps what was typed when it fails, and does not close without asking', async () => {
    create.mockRejectedValueOnce(refused).mockRejectedValueOnce(lostAnswer);
    const user = await openSheet();
    await user.type(screen.getByRole('textbox', { name: /^Title/ }), 'Intros');
    pick(new File(['x'], 'intros.pdf'));
    await user.click(button('Add script'));
    expect(await screen.findByRole('alert')).toHaveTextContent("The script wasn't saved.Title is too long.");
    expect(load).toHaveBeenCalledTimes(1);
    await user.click(button('Add script'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('may not be saved.'));
    expect(screen.getByRole('alert')).toHaveTextContent('Look in the list');
    expect(load).toHaveBeenCalledTimes(2);

    await user.click(button('Cancel'));
    await user.click(button('Keep editing'));
    expect(screen.getByRole('textbox', { name: /^Title/ })).toHaveValue('Intros');
    await user.click(button('Cancel'));
    await user.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('sends nothing while it asks whether to close', async () => {
    const user = await openSheet();
    await user.type(screen.getByRole('textbox', { name: /^Title/ }), 'Intros');
    pick(new File(['x'], 'intros.pdf'));
    await user.click(button('Cancel'));
    fireEvent.submit(document.querySelector('form')!);
    expect(create).not.toHaveBeenCalled();
    await user.click(button('Keep editing'));
    fireEvent.submit(document.querySelector('form')!);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  });

  it('changes one, and sends a file only when there is another', async () => {
    const user = userEvent.setup();
    renderPage({ search: '&file=2' });
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const sheet = screen.getByRole('dialog', { name: 'Edit script' });
    expect(sheet).toHaveTextContent('muzzle.docx');
    await user.type(within(sheet).getByRole('textbox', { name: 'Description' }), 'Step by step');
    await user.click(button('Save changes'));
    await waitFor(() => expect(sheet).not.toBeInTheDocument());
    expect(update.mock.calls[0].slice(0, 2)).toEqual([7, 2]);
    expect(sent(update.mock.calls[0][2])).toEqual({ title: 'Muzzle training', description: 'Step by step', order_index: '0' });
    expect(load).toHaveBeenCalledTimes(2);
  });
});
