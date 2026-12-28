import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError } from 'axios';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { animalTagsApi, commentTagsApi, groupsApi } from '../../../../api/client';
import { ToastProvider } from '../../../../contexts/ToastContext';
import TagsPage from './TagsPage';

const state = vi.hoisted(() => ({ isAdmin: true }));
vi.mock('../../../../hooks/useAuth', () => ({ useAuth: () => ({ isAdmin: state.isAdmin }) }));
vi.mock('../../../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/client')>();
  const mocked = <T extends object>(api: T) => Object.fromEntries(Object.keys(api).map((name) => [name, vi.fn()])) as T;
  return { ...actual, animalTagsApi: mocked(actual.animalTagsApi), commentTagsApi: mocked(actual.commentTagsApi), groupsApi: mocked(actual.groupsApi) };
});

const answer = <T,>(data: T) => Promise.resolve({ data }) as never;
const refuse = (error: string) =>
  Promise.reject(new AxiosError('no', undefined, undefined, undefined, { status: 500, data: { error } } as never)) as never;

const Address = () => <output data-testid="address">{useLocation().search}</output>;
const renderPage = (search = '') =>
  render(
    <MemoryRouter initialEntries={[`/admin/animal-tags${search}`]}>
      <ToastProvider><TagsPage /><Address /></ToastProvider>
    </MemoryRouter>,
  );
const user = userEvent.setup();
const address = () => screen.getByTestId('address').textContent;
const section = (name: string) => within(screen.getByRole('region', { name }));

beforeEach(() => {
  vi.clearAllMocks();
  state.isAdmin = true;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(groupsApi.getAll).mockImplementation(() => answer([{ id: 2, name: 'Dogs' }, { id: 1, name: 'Cats' }]));
  vi.mocked(groupsApi.getMembership).mockImplementation((id) => answer({ is_group_admin: id === 2 }));
  vi.mocked(animalTagsApi.getAll).mockImplementation((id) => answer(id === 1 ? [] : [
    { id: 11, name: 'shy', category: 'behavior', color: '#A855F7' },
    { id: 12, name: 'staff only', category: 'walker_status', color: '#f87171' },
  ]));
  vi.mocked(commentTagsApi.getAll).mockImplementation(() => answer([
    { id: 21, name: 'medical', color: '#ef4444', is_system: true }, { id: 22, name: 'Training', color: '#60a5fa', is_system: false },
  ]));
  vi.mocked(groupsApi.getUserSkillTags).mockImplementation(() => answer([{ id: 31, name: 'experienced', color: '#22c55e' }]));
  [animalTagsApi.create, animalTagsApi.update, animalTagsApi.delete, commentTagsApi.create, commentTagsApi.delete,
    groupsApi.createUserSkillTag, groupsApi.updateUserSkillTag, groupsApi.deleteUserSkillTag,
  ].forEach((send) => vi.mocked(send as () => never).mockImplementation(() => answer({})));
});

describe('TagsPage', () => {
  it('shows one group and one kind at a time, as in its address', async () => {
    renderPage('?group=2');
    expect(await screen.findByRole('region', { name: 'Behavior' })).toHaveTextContent('Shy');
    expect(section('Walker level').getByRole('listitem')).toHaveTextContent('Staff only');

    await user.click(screen.getByRole('link', { name: 'Members' }));
    expect(section('Member tags').getByRole('listitem')).toHaveTextContent('Experienced');
    expect(address()).toBe('?group=2&tab=member');

    await user.selectOptions(screen.getByLabelText('Group'), 'Cats');
    expect(address()).toBe('?group=1&tab=member');
    await waitFor(() => expect(groupsApi.getUserSkillTags).toHaveBeenLastCalledWith(1));
  });

  it('opens the first group when the address has none, or one that is not theirs', async () => {
    renderPage('?group=99&tab=nonsense');
    expect(await screen.findByRole('region', { name: 'Behavior' })).toHaveTextContent('No tags yet.');
    expect(screen.getByLabelText('Group')).toHaveDisplayValue('Cats');
  });

  it('gives group admins only the groups they are an admin of', async () => {
    state.isAdmin = false;
    renderPage('?group=1');
    expect(await screen.findByLabelText('Group')).toHaveDisplayValue('Dogs');
    expect(screen.queryByRole('option', { name: 'Cats' })).not.toBeInTheDocument();
  });

  it('tells members that they cannot change tags', async () => {
    state.isAdmin = false;
    vi.mocked(groupsApi.getMembership).mockImplementation(() => answer({ is_group_admin: false }));
    renderPage();
    expect(await screen.findByText('Only the admins of a group can change its tags.')).toBeInTheDocument();
    expect(animalTagsApi.getAll).not.toHaveBeenCalled();
  });

  it('adds a tag of the kind whose Add was used, in lower case', async () => {
    renderPage('?group=2');
    await screen.findByRole('region', { name: 'Walker level' });
    await user.click(section('Walker level').getByRole('button', { name: 'Add to Walker level' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Add an animal tag' }));
    expect(sheet.getByRole('radio', { name: 'Walker level' })).toBeChecked();
    // Red is taken.
    expect(sheet.getByRole('radio', { name: 'Orange' })).toBeChecked();

    await user.click(sheet.getByRole('button', { name: 'Add tag' }));
    expect(sheet.getByRole('alert')).toHaveTextContent('Give the tag a name.');
    await user.type(sheet.getByLabelText(/^Name/), ' SHY ');
    await user.click(sheet.getByRole('button', { name: 'Add tag' }));
    expect(sheet.getByRole('alert')).toHaveTextContent('There is already a tag called shy.');
    expect(animalTagsApi.create).not.toHaveBeenCalled();

    await user.clear(sheet.getByLabelText(/^Name/));
    await user.type(sheet.getByLabelText(/^Name/), 'Green Walkers');
    await user.click(sheet.getByRole('radio', { name: 'Green' }));
    await user.click(sheet.getByRole('button', { name: 'Add tag' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(animalTagsApi.create).toHaveBeenCalledWith(2, { name: 'green walkers', color: '#22c55e', category: 'walker_status' });
    expect(animalTagsApi.getAll).toHaveBeenCalledTimes(2);
  });

  it('changes a tag, and keeps a color that is not one of the choices', async () => {
    renderPage('?group=2');
    await user.click(await screen.findByRole('button', { name: 'Edit shy' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Edit Shy' }));
    expect(sheet.getByRole('radio', { name: 'The color it has' })).toBeChecked();
    await user.clear(sheet.getByLabelText(/^Name/));
    await user.type(sheet.getByLabelText(/^Name/), 'timid');
    await user.click(sheet.getByRole('button', { name: 'Save tag' }));
    await waitFor(() => expect(animalTagsApi.update).toHaveBeenCalledWith(2, 11, { name: 'timid', color: '#A855F7', category: 'behavior' }));
  });

  it('says why a tag was not saved, and keeps what was typed', async () => {
    vi.mocked(groupsApi.updateUserSkillTag).mockImplementation(() => refuse('Failed to update skill tag'));
    renderPage('?group=2&tab=member');
    await user.click(await screen.findByRole('button', { name: 'Edit experienced' }));
    const sheet = within(screen.getByRole('dialog'));
    await user.type(sheet.getByLabelText(/^Name/), ' walker');
    await user.click(sheet.getByRole('button', { name: 'Save tag' }));
    expect(await sheet.findByText("The tag wasn't saved.")).toBeInTheDocument();
    expect(sheet.getByLabelText(/^Name/)).toHaveValue('experienced walker');
  });

  it('asks before it deletes a tag', async () => {
    renderPage('?group=2');
    await user.click(await screen.findByRole('button', { name: 'Edit shy' }));
    await user.click(screen.getByRole('button', { name: 'Delete this tag' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Delete Shy?' }));
    expect(sheet.getByText(/comes off every animal that has it in Dogs/)).toBeInTheDocument();
    expect(animalTagsApi.delete).not.toHaveBeenCalled();
    await user.click(sheet.getByRole('button', { name: 'Delete tag' }));
    await waitFor(() => expect(animalTagsApi.delete).toHaveBeenCalledWith(2, 11));
  });

  it('adds and deletes note tags, but not the built-in ones', async () => {
    renderPage('?group=2&tab=note');
    await screen.findByRole('region', { name: 'Note tags' });
    expect(section('Note tags').getByText('Built in')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete medical' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Add to Note tags' }));
    await user.type(screen.getByLabelText(/^Name/), 'Adoption');
    expect(screen.queryByRole('radio', { name: 'Behavior' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add tag' }));
    await waitFor(() => expect(commentTagsApi.create).toHaveBeenCalledWith(2, 'Adoption', expect.any(String)));

    await user.click(await screen.findByRole('button', { name: 'Delete Training' }));
    await user.click(screen.getByRole('button', { name: 'Delete tag' }));
    await waitFor(() => expect(commentTagsApi.delete).toHaveBeenCalledWith(2, 22));
  });

  it('can try again when the tags or the groups cannot be loaded', async () => {
    vi.mocked(groupsApi.getAll).mockImplementationOnce(() => refuse('down'));
    vi.mocked(commentTagsApi.getAll).mockImplementationOnce(() => refuse('down'));
    renderPage('?group=2');
    await screen.findByText(/Couldn't load your groups/);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText(/Couldn't load the tags/);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('region', { name: 'Behavior' })).toHaveTextContent('Shy');
  });
});
