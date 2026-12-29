import { useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { animalCommentsApi, animalsApi, animalTagsApi, commentTagsApi, groupsApi, scriptsApi } from '../../../api/client';
import type { Animal, Group, Script } from '../../../api/client';
import { ToastProvider } from '../../../contexts/ToastContext';
import UnsavedScripts from '../animal/UnsavedScripts';
import { makePicture } from '../photos/picture';
import type { Area, Edits } from '../photos/picture';
import AnimalFormPage from './AnimalFormPage';
import DeleteAnimal from './DeleteAnimal';

vi.mock('../../../hooks/useShelterTimeZone', () => ({ useShelterTimeZone: () => 'America/Chicago' }));
vi.mock('../../../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 1, public_id: 'me' } }) }));
vi.mock('../photos/picture', async (importOriginal) => ({ ...(await importOriginal<typeof import('../photos/picture')>()), makePicture: vi.fn() }));
// The real frame needs a canvas and a size. This one crops to the top left quarter.
vi.mock('../photos/PhotoEditor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../photos/PhotoEditor')>()),
  CropStage: ({ edits, onArea }: { edits: Edits; onArea: (area: Area) => void }) => {
    const [start] = useState(edits.area ?? { x: 0, y: 0, width: 100, height: 100 });
    useEffect(() => onArea(start), [onArea, start]);
    return <button type="button" onClick={() => onArea({ x: 0, y: 0, width: 50, height: 50 })}>Crop to a quarter</button>;
  },
}));
vi.mock('../../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/client')>();
  return {
    ...actual,
    animalsApi: {
      ...actual.animalsApi, getById: vi.fn(), checkDuplicates: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), uploadImage: vi.fn(),
      getImages: vi.fn(), setProfilePicture: vi.fn(), uploadProtocolDocument: vi.fn(), deleteProtocolDocument: vi.fn(),
    },
    groupsApi: { ...actual.groupsApi, getById: vi.fn() },
    animalTagsApi: { ...actual.animalTagsApi, getAll: vi.fn(), assignToAnimal: vi.fn() },
    scriptsApi: { ...actual.scriptsApi, getAll: vi.fn(), setAnimalScripts: vi.fn() },
    commentTagsApi: { ...actual.commentTagsApi, getAll: vi.fn() },
    animalCommentsApi: { ...actual.animalCommentsApi, getAll: vi.fn(), create: vi.fn() },
  };
});

// A Wednesday. 10 days on is a Saturday.
const TODAY = '2026-12-16';

const answer = <T,>(data: T) => Promise.resolve({ data }) as never;
const refuse = () => Promise.reject({ isAxiosError: true, response: { status: 400, data: {} } }) as never;
const dropConnection = () => Promise.reject({ isAxiosError: true }) as never;
const animal = (more: Partial<Animal> = {}) =>
  ({
    id: 5, group_id: 7, name: 'Juniper', species: 'Dog', breed: 'Shepherd mix', age: 3, estimated_birth_date: '2023-06-10T00:00:00Z',
    arrival_date: '2026-10-01T00:00:00Z', description: '', trainer_notes: '', image_url: '', status: 'available', is_returned: false,
    tags: [], scripts: [], ...more,
  }) as Animal;
const script = (id: number, title: string, description = '') => ({ id, title, description, file_name: `${id}.pdf` }) as Script;
const scriptsOf = (...ids: number[]) => ids.map((id) => ({ id }) as Script);
const inQuarantine = (start: string, end: string, more: Partial<Animal> = {}) =>
  animal({
    status: 'bite_quarantine', quarantine_start_date: `${start}T00:00:00Z`, quarantine_end_date: `${end}T00:00:00Z`,
    quarantine_approval_status: 'requested', quarantine_incident_details: 'Nipped.', ...more,
  });

let stored: Animal;
let group: Group;
let groupScripts: Script[];

const Address = () => {
  const { pathname, search, state } = useLocation();
  return (
    <>
      <output data-testid="address">{pathname + search}</output>
      <output data-testid="state">{JSON.stringify(state)}</output>
    </>
  );
};
const Form = () => {
  const { id } = useParams();
  return <AnimalFormPage groupId={7} animalId={id ? Number(id) : undefined} />;
};
const address = () => screen.getByTestId('address').textContent;
const renderForm = async (path = '/groups/7/animals/new') => {
  render(
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider>
        <Routes>
          <Route path="/groups/7/animals/new" element={<Form />} />
          <Route path="/groups/7/animals/:id" element={<Form />} />
          <Route path="/groups/7/animals/:id/view" element={null} />
          <Route path="/groups/7" element={null} />
        </Routes>
        <Address />
      </ToastProvider>
    </MemoryRouter>,
  );
  await screen.findByRole('textbox', { name: /^Name/ });
  await waitFor(() => expect(screen.queryByText('Loading…')).not.toBeInTheDocument());
};
const edit = () => renderForm('/groups/7/animals/5');

const click = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));
const field = (name: string | RegExp) => screen.getByLabelText(name);
const type = (name: string | RegExp, text: string) => userEvent.type(field(name), text);
const setDate = (name: string | RegExp, value: string) => fireEvent.change(field(name), { target: { value } });
const status = () => screen.getByRole('combobox', { name: 'Status' });
const pickStatus = (value: string) => userEvent.selectOptions(status(), value);
const dialog = (name: string | RegExp) => within(screen.getByRole('dialog', { name }));
const sentUpdate = () => vi.mocked(animalsApi.update).mock.calls[0][2];
const save = () => click('Save changes');
const saved = () => waitFor(() => expect(address()).toBe('/groups/7/animals/5/view'));
// Takes Leash walking away and picks Muzzle training.
const changeTheScripts = async () => {
  await click('Remove Leash walking');
  await click('Choose scripts');
  await userEvent.click(dialog(/Choose scripts/).getByRole('checkbox', { name: /Muzzle training/ }));
  await userEvent.click(dialog(/Choose scripts/).getByRole('button', { name: /^Use/ }));
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${TODAY}T18:00:00Z`) });
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  stored = animal();
  group = { id: 7, name: 'Dogs', has_protocols: true } as Group;
  groupScripts = [script(1, 'Leash walking', 'What to do on a walk'), script(2, 'Door manners', 'Waiting before going out'), script(3, 'Muzzle training')];
  vi.mocked(animalsApi.getById).mockImplementation(() => answer(stored));
  vi.mocked(animalsApi.checkDuplicates).mockImplementation(() => answer({ animals: [] }));
  vi.mocked(animalsApi.create).mockImplementation(() => answer(animal({ id: 31 })));
  vi.mocked(animalsApi.update).mockImplementation(() => answer(stored));
  vi.mocked(animalsApi.delete).mockImplementation(() => answer({}));
  vi.mocked(animalsApi.getImages).mockImplementation(() => answer([]));
  vi.mocked(animalsApi.uploadImage).mockImplementation(() => answer({ url: '/new.jpg' }));
  vi.mocked(animalsApi.uploadProtocolDocument).mockImplementation(() => answer({ url: '/doc', name: 'care.pdf', size: 1 }));
  vi.mocked(animalsApi.deleteProtocolDocument).mockImplementation(() => answer({}));
  vi.mocked(groupsApi.getById).mockImplementation(() => answer(group));
  vi.mocked(animalTagsApi.getAll).mockImplementation(() => answer([{ id: 4, name: 'Reactive', category: 'behavior' }]));
  vi.mocked(animalTagsApi.assignToAnimal).mockImplementation(() => answer({}));
  vi.mocked(scriptsApi.getAll).mockImplementation(() => answer(groupScripts));
  vi.mocked(scriptsApi.setAnimalScripts).mockImplementation(() => answer({}));
  vi.mocked(commentTagsApi.getAll).mockImplementation(() => answer([{ id: 3, name: 'behavior' }]));
  vi.mocked(animalCommentsApi.getAll).mockImplementation(() => answer({ comments: [], total: 43, hasMore: false }));
  vi.mocked(animalCommentsApi.create).mockImplementation(() => answer({}));
  vi.mocked(makePicture).mockImplementation(async (source) => ({ blob: source, width: 300, height: 400 }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('AnimalFormPage: adding', () => {
  it('asks for a name of 2 letters before sending anything', async () => {
    await renderForm();
    await type(/^Name/, 'J');
    await click('Add animal');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a name of at least 2 letters.');
    expect(field(/^Name/)).toHaveFocus();
    expect(animalsApi.create).not.toHaveBeenCalled();
  });

  it('creates the animal from the form, arriving today', async () => {
    await renderForm();
    await type(/^Name/, ' Juniper ');
    await type('Species', 'Dog');
    await type('Breed', 'Shepherd mix');
    await type('Years', '2');
    await type('Months', '3');
    await type('Description', 'Loves water.');
    await click('Add animal');
    await waitFor(() => expect(address()).toBe('/groups/7?view=animals'));
    expect(animalsApi.create).toHaveBeenCalledWith(7, {
      name: 'Juniper', species: 'Dog', breed: 'Shepherd mix', age: 2, estimated_birth_date: '2024-09-16', description: 'Loves water.',
      trainer_notes: '', image_url: '', status: 'available', arrival_date: TODAY, is_returned: false,
    });
    expect(screen.getByText('Juniper is added')).toBeInTheDocument();
    expect(scriptsApi.setAnimalScripts).not.toHaveBeenCalled();
    expect(animalTagsApi.assignToAnimal).not.toHaveBeenCalled();
  });

  it('warns about animals with the same name, showing 3 of them', async () => {
    vi.mocked(animalsApi.checkDuplicates).mockImplementation(() => answer({ animals: [1, 2, 3, 4, 5].map((id) => animal({ id })) }));
    await renderForm();
    await type(/^Name/, 'Juniper');
    expect(await screen.findByText('There are already 5 animals called Juniper')).toBeInTheDocument();
    expect(screen.getAllByText(/^Juniper \(ID/)).toHaveLength(3);
    expect(screen.getByText('And 2 more.')).toBeInTheDocument();
  });

  it('shows a quarantine\'s fields at once, dated today and ending on a weekday', async () => {
    await renderForm();
    await pickStatus('bite_quarantine');
    expect(field(/^Bite date/)).toHaveValue(TODAY);
    expect(field('Quarantine ends')).toHaveValue('2026-12-28');
    expect(field(/^What happened/)).toHaveValue('');
  });

  it('sends nothing for a quarantine without a bite date or what happened', async () => {
    await renderForm();
    await type(/^Name/, 'Juniper');
    await pickStatus('bite_quarantine');
    await click('Add animal');
    expect(screen.getByRole('alert')).toHaveTextContent('Write what happened.');
    expect(field(/^What happened/)).toHaveFocus();
    await type(/^What happened/, 'Nipped a hand.');
    setDate(/^Bite date/, '');
    await click('Add animal');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter the date of the bite.');
    expect(animalsApi.create).not.toHaveBeenCalled();
    expect(animalCommentsApi.create).not.toHaveBeenCalled();
  });

  it('sends a quarantine and then writes a note about the bite', async () => {
    await renderForm();
    await type(/^Name/, 'Juniper');
    await pickStatus('bite_quarantine');
    await type(/^What happened/, 'Nipped a hand.');
    await click('Add animal');
    await waitFor(() => expect(animalCommentsApi.create).toHaveBeenCalled());
    expect(animalsApi.create).toHaveBeenCalledWith(7, expect.objectContaining({
      status: 'bite_quarantine', quarantine_start_date: TODAY, quarantine_end_date: '2026-12-28',
      quarantine_approval_status: 'requested', quarantine_incident_details: 'Nipped a hand.',
    }));
    expect(animalCommentsApi.create).toHaveBeenCalledWith(7, 31, expect.stringMatching(/^🚨 BITE QUARANTINE[\s\S]*Nipped a hand\./), undefined, [3]);
  });

  it('sends tags, the protocol document and scripts for the new animal', async () => {
    const file = new File(['x'], 'care.pdf', { type: 'application/pdf' });
    await renderForm();
    await type(/^Name/, 'Juniper');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Reactive' }));
    await userEvent.upload(screen.getByLabelText('Protocol document', { selector: 'input' }), file);
    await click('Choose scripts');
    await userEvent.click(dialog('Choose scripts for Juniper').getByRole('checkbox', { name: /Door manners/ }));
    await click('Use 1 script');
    await click('Add animal');
    await waitFor(() => expect(address()).toBe('/groups/7?view=animals'));
    expect(animalTagsApi.assignToAnimal).toHaveBeenCalledWith(7, 31, [4]);
    expect(animalsApi.uploadProtocolDocument).toHaveBeenCalledWith(7, 31, file);
    expect(scriptsApi.setAnimalScripts).toHaveBeenCalledWith(7, 31, [2]);
  });

  it('keeps the animal when only the scripts fail, and its page gets them to try again', async () => {
    vi.mocked(scriptsApi.setAnimalScripts).mockImplementation(refuse);
    await renderForm();
    await type(/^Name/, 'Juniper');
    await click('Choose scripts');
    await userEvent.click(dialog(/Choose scripts/).getByRole('checkbox', { name: /Leash walking/ }));
    await userEvent.click(dialog(/Choose scripts/).getByRole('checkbox', { name: /Door manners/ }));
    await click('Use 2 scripts');
    await click('Add animal');
    await waitFor(() => expect(address()).toBe('/groups/7/animals/31/view'));
    expect(JSON.parse(screen.getByTestId('state').textContent!)).toEqual({ unsavedScripts: { by: 'me', ids: [1, 2] } });
    expect(screen.queryByText(/wasn't added|weren't saved/)).not.toBeInTheDocument();
    expect(animalsApi.delete).not.toHaveBeenCalled();
  });

  it('keeps what was typed when the animal is not added, and can try again', async () => {
    vi.mocked(animalsApi.create).mockImplementationOnce(refuse);
    await renderForm();
    await type(/^Name/, 'Juniper');
    await type('Breed', 'Shepherd mix');
    await type('Description', 'Loves water.');
    await click('Add animal');
    expect(await screen.findByRole('alert')).toHaveTextContent("Juniper wasn't added.");
    expect(address()).toBe('/groups/7/animals/new');
    expect(field(/^Name/)).toHaveValue('Juniper');
    expect(field('Breed')).toHaveValue('Shepherd mix');
    expect(field('Description')).toHaveValue('Loves water.');
    await click('Try again');
    await waitFor(() => expect(address()).toBe('/groups/7?view=animals'));
    expect(animalsApi.create).toHaveBeenCalledTimes(2);
  });

  it('does not add the animal again when only the answer was lost', async () => {
    vi.mocked(animalsApi.create).mockImplementation(() => {
      stored = inQuarantine(TODAY, '2026-12-28', {
        id: 31, species: '', breed: '', age: 0, estimated_birth_date: undefined, arrival_date: TODAY,
      });
      return dropConnection();
    });
    vi.mocked(animalsApi.checkDuplicates).mockImplementation(() => answer({ animals: [animal({ id: 8 })] }));
    await renderForm();
    await type(/^Name/, 'Juniper');
    await pickStatus('bite_quarantine');
    await type(/^What happened/, 'Nipped.');
    await click('Choose scripts');
    await userEvent.click(dialog(/Choose scripts/).getByRole('checkbox', { name: /Leash walking/ }));
    await click('Use 1 script');
    await click('Add animal');
    expect(await screen.findByText("It isn't clear whether Juniper was added.")).toBeInTheDocument();
    // Still no connection.
    vi.mocked(animalsApi.checkDuplicates).mockClear().mockImplementation(dropConnection);
    await click('Try again');
    expect(animalsApi.checkDuplicates).toHaveBeenCalled();
    expect(await screen.findByText("It isn't clear whether Juniper was added.")).toBeInTheDocument();
    vi.mocked(animalsApi.checkDuplicates).mockImplementation(() => answer({ animals: [animal({ id: 8 }), stored] }));
    await click('Try again');
    await waitFor(() => expect(address()).toBe('/groups/7?view=animals'));
    expect(animalsApi.create).toHaveBeenCalledTimes(1);
    expect(animalCommentsApi.create).toHaveBeenCalledTimes(1);
    expect(scriptsApi.setAnimalScripts).toHaveBeenCalledWith(7, 31, [1]);
  });

  it('does not write over an animal that someone else added with that name', async () => {
    vi.mocked(animalsApi.create).mockImplementationOnce(() => {
      vi.mocked(animalsApi.checkDuplicates).mockImplementation(() => answer({ animals: [animal({ id: 8, species: '', breed: '', estimated_birth_date: undefined, arrival_date: TODAY, image_url: '/theirs.jpg' })] }));
      return dropConnection();
    });
    await renderForm();
    await type(/^Name/, 'Juniper');
    await click('Add animal');
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Another animal called Juniper was added meanwhile.')).toBeInTheDocument();
    expect(animalsApi.update).not.toHaveBeenCalled();
    expect(animalsApi.create).toHaveBeenCalledTimes(1);
    await click('Try again');
    await waitFor(() => expect(address()).toBe('/groups/7?view=animals'));
    expect(animalsApi.create).toHaveBeenCalledTimes(2);
    expect(animalsApi.update).not.toHaveBeenCalled();
  });

  it('adds the animal on another try when it never arrived', async () => {
    vi.mocked(animalsApi.create).mockImplementationOnce(dropConnection);
    await renderForm();
    await type(/^Name/, 'Juniper');
    await click('Add animal');
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(address()).toBe('/groups/7?view=animals'));
    expect(animalsApi.create).toHaveBeenCalledTimes(2);
  });

  it('refuses a bite date after today', async () => {
    await renderForm();
    await type(/^Name/, 'Juniper');
    await pickStatus('bite_quarantine');
    await type(/^What happened/, 'Nipped.');
    setDate(/^Bite date/, '2027-03-01');
    await click('Add animal');
    expect(screen.getByRole('alert')).toHaveTextContent("This date can't be later than today.");
    expect(animalsApi.create).not.toHaveBeenCalled();
  });

  it('adds once for a double click', async () => {
    vi.mocked(animalsApi.create).mockImplementation(() => new Promise(() => {}) as never);
    await renderForm();
    await type(/^Name/, 'Juniper');
    await userEvent.dblClick(screen.getByRole('button', { name: 'Add animal' }));
    expect(animalsApi.create).toHaveBeenCalledTimes(1);
  });

  it('has no scripts for a group without protocols', async () => {
    group = { ...group, has_protocols: false };
    await renderForm();
    expect(screen.queryByRole('region', { name: 'Scripts' })).not.toBeInTheDocument();
    expect(scriptsApi.getAll).not.toHaveBeenCalled();
  });

  it('says when the group has no scripts to choose', async () => {
    groupScripts = [];
    await renderForm();
    expect(screen.getByText(/Dogs has no scripts yet/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Choose scripts' })).not.toBeInTheDocument();
  });
});

describe('AnimalFormPage: choosing scripts', () => {
  const boxes = () => dialog(/Choose scripts/).getAllByRole('checkbox');

  it('searches titles and descriptions', async () => {
    await renderForm();
    await click('Choose scripts');
    const search = dialog('Choose scripts').getByRole('searchbox', { name: 'Search scripts' });
    await userEvent.type(search, 'muzzle');
    expect(boxes()).toHaveLength(1);
    expect(boxes()[0]).toHaveAccessibleName(/Muzzle training/);
    await userEvent.clear(search);
    await userEvent.type(search, 'going out');
    expect(boxes()).toHaveLength(1);
    expect(boxes()[0]).toHaveAccessibleName(/Door manners/);
  });

  it('changes the form only on using the ticked ones', async () => {
    stored = animal({ scripts: scriptsOf(1) });
    await edit();
    await click('Choose scripts');
    await userEvent.click(dialog(/Choose scripts/).getByRole('checkbox', { name: /Leash walking/ }));
    expect(screen.getByRole('button', { name: 'Use no scripts' })).toBeInTheDocument();
    await userEvent.click(dialog(/Choose scripts/).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await click('Remove Leash walking');
    expect(screen.getByText('None chosen yet.')).toBeInTheDocument();
    expect(scriptsApi.setAnimalScripts).not.toHaveBeenCalled();
  });
});

describe('AnimalFormPage: editing', () => {
  it('fills the fields', async () => {
    stored = animal({ description: 'Loves water.', trainer_notes: 'Long leash.', is_returned: true, tags: [{ id: 4 }] as Animal['tags'] });
    await edit();
    expect(screen.getByRole('heading', { level: 1, name: 'Edit Juniper' })).toBeInTheDocument();
    expect(field(/^Name/)).toHaveValue('Juniper');
    expect(field('Species')).toHaveValue('Dog');
    expect(field('Breed')).toHaveValue('Shepherd mix');
    expect(field('Years')).toHaveValue('3');
    expect(field('Months')).toHaveValue('6');
    expect(field('Date in shelter')).toHaveValue('2026-10-01');
    expect(screen.getByRole('checkbox', { name: /Adopted before and returned/ })).toBeChecked();
    expect(status()).toHaveValue('available');
    expect(field('Description')).toHaveValue('Loves water.');
    expect(field('Meet with trainer notes')).toHaveValue('Long leash.');
    expect(screen.getByRole('checkbox', { name: 'Reactive' })).toBeChecked();
  });

  it('sends nothing when nothing changed', async () => {
    stored = animal({ scripts: scriptsOf(1), tags: [{ id: 4 }] as Animal['tags'] });
    await edit();
    await save();
    await saved();
    expect(animalsApi.update).not.toHaveBeenCalled();
    expect(animalTagsApi.assignToAnimal).not.toHaveBeenCalled();
    expect(scriptsApi.setAnimalScripts).not.toHaveBeenCalled();
  });

  it('sends no birth date for an age that was not touched', async () => {
    stored = animal({ scripts: scriptsOf(1) });
    await edit();
    await type('Description', 'Loves water.');
    await save();
    await saved();
    expect(sentUpdate()).toMatchObject({ description: 'Loves water.', age: 3 });
    expect(sentUpdate().estimated_birth_date).toBeUndefined();
    expect(scriptsApi.setAnimalScripts).not.toHaveBeenCalled();
  });

  it('adds and takes away scripts on top of what the animal has by then', async () => {
    groupScripts = [...groupScripts, script(9, 'Crate time')];
    stored = animal({ scripts: scriptsOf(1, 2) });
    await edit();
    await changeTheScripts();
    // Meanwhile someone else added 9, and 2 was deleted from the group.
    stored = animal({ scripts: scriptsOf(1, 2, 9) });
    groupScripts = groupScripts.filter(({ id }) => id !== 2);
    await save();
    await saved();
    expect(scriptsApi.setAnimalScripts).toHaveBeenCalledWith(7, 5, [3, 9]);
    expect(animalsApi.update).not.toHaveBeenCalled();
  });

  it('stays when the scripts fail, and tries only them again', async () => {
    vi.mocked(scriptsApi.setAnimalScripts).mockImplementationOnce(refuse);
    stored = animal({ scripts: scriptsOf(1) });
    await edit();
    await type('Description', 'Loves water.');
    await changeTheScripts();
    await save();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("The scripts weren't saved.");
    expect(alert).toHaveTextContent('Your other changes are saved.');
    expect(address()).toBe('/groups/7/animals/5');
    await click('Try again');
    await saved();
    expect(animalsApi.update).toHaveBeenCalledTimes(1);
    expect(scriptsApi.setAnimalScripts).toHaveBeenCalledTimes(2);
    expect(scriptsApi.setAnimalScripts).toHaveBeenLastCalledWith(7, 5, [3]);
  });

  it('tries only the note again when it fails', async () => {
    vi.mocked(animalCommentsApi.create).mockImplementationOnce(refuse);
    await edit();
    await pickStatus('bite_quarantine');
    await type(/^What happened/, 'Nipped a hand.');
    await save();
    expect(await screen.findByRole('alert')).toHaveTextContent("The note about the bite wasn't saved.");
    await click('Try again');
    await saved();
    expect(animalsApi.update).toHaveBeenCalledTimes(1);
    expect(animalCommentsApi.create).toHaveBeenCalledTimes(2);
    expect(vi.mocked(animalCommentsApi.create).mock.calls[1]).toEqual(vi.mocked(animalCommentsApi.create).mock.calls[0]);
  });

  it('writes a late note as the form has it by then, and never twice', async () => {
    vi.mocked(animalCommentsApi.create).mockImplementationOnce(refuse).mockImplementationOnce(refuse);
    await edit();
    await pickStatus('bite_quarantine');
    await type(/^What happened/, 'Nipped a hand.');
    await save();
    await screen.findByRole('alert');
    await type(/^What happened/, ' No blood.');
    await click('Try again');
    await waitFor(() => expect(animalCommentsApi.create).toHaveBeenCalledTimes(2));
    const content = vi.mocked(animalCommentsApi.create).mock.calls[1][2];
    expect(content).toContain('Nipped a hand. No blood.');
    // It did arrive that time.
    vi.mocked(animalCommentsApi.getAll).mockImplementation(() => answer({ comments: [{ content }], total: 1 }));
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await saved();
    expect(animalCommentsApi.create).toHaveBeenCalledTimes(2);
  });

  it('looks what the server has after a lost answer, before leaving a change out', async () => {
    vi.mocked(animalsApi.update).mockImplementationOnce(() => {
      stored = inQuarantine(TODAY, '2026-12-28');
      return dropConnection();
    });
    await edit();
    await pickStatus('bite_quarantine');
    await type(/^What happened/, 'Nipped.');
    await save();
    expect(await screen.findByText("It isn't clear whether Juniper was saved.")).toBeInTheDocument();
    await pickStatus('available');
    await save();
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'End bite quarantine?' })).getByRole('button', { name: 'End quarantine' }));
    await saved();
    expect(vi.mocked(animalsApi.update).mock.calls[1][2]).toMatchObject({ status: 'available', quarantine_end_date: TODAY });
    expect(vi.mocked(animalCommentsApi.create).mock.calls[0][2]).toContain('Nipped.');
  });

  it('keeps a quarantine that someone else started after a lost save', async () => {
    vi.mocked(animalsApi.update).mockImplementationOnce(() => {
      stored = inQuarantine('2026-12-14', '2026-12-24', { quarantine_approval_status: 'granted' });
      return dropConnection();
    });
    await edit();
    await type('Description', 'Calm.');
    await save();
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'End bite quarantine?' })).getByRole('button', { name: 'Keep in quarantine' }));
    await save();
    await saved();
    expect(vi.mocked(animalsApi.update).mock.calls[1][2]).toMatchObject({
      description: 'Calm.', status: 'bite_quarantine', quarantine_start_date: '2026-12-14', quarantine_end_date: '2026-12-24',
      quarantine_approval_status: 'granted', quarantine_incident_details: 'Nipped.',
    });
    expect(animalCommentsApi.create).not.toHaveBeenCalled();
  });

  it('asks before taking an animal out of Archived', async () => {
    stored = animal({ status: 'archived' });
    await edit();
    await pickStatus('available');
    await userEvent.click(dialog('Take Juniper out of Archived?').getByRole('button', { name: 'Keep archived' }));
    expect(status()).toHaveValue('archived');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps permission that was not requested as it is', async () => {
    stored = inQuarantine('2026-12-10', '2026-12-21', { quarantine_approval_status: '' });
    await edit();
    expect(field('Permission to work')).toHaveValue('');
    await type('Description', 'Calm.');
    await save();
    await saved();
    expect(sentUpdate().quarantine_approval_status).toBe('');
    expect(animalCommentsApi.create).not.toHaveBeenCalled();
  });

  it('deletes the protocol document only on saving', async () => {
    stored = animal({ protocol_document_url: '/doc', protocol_document_name: 'care.pdf' });
    await edit();
    await click('Remove');
    expect(animalsApi.deleteProtocolDocument).not.toHaveBeenCalled();
    await save();
    await saved();
    expect(animalsApi.deleteProtocolDocument).toHaveBeenCalledWith(7, 5);
  });

  it('says what deleting takes with it, deletes, and goes to the animals', async () => {
    stored = animal({ image_count: 9, video_count: 1 });
    await edit();
    await click('Delete Juniper');
    const sheet = dialog('Delete Juniper?');
    expect(await sheet.findByText(/43 notes, 9 photos, and 1 video\./)).toBeInTheDocument();
    await userEvent.click(sheet.getByRole('button', { name: 'Delete Juniper' }));
    await waitFor(() => expect(address()).toBe('/groups/7?view=animals'));
    expect(animalsApi.delete).toHaveBeenCalledWith(7, 5);
  });
});

describe('AnimalFormPage: leaving while something is sent', () => {
  it('does not go to the animals once a delete is done', async () => {
    const onDeleted = vi.fn();
    let finish = () => {};
    vi.mocked(animalsApi.delete).mockImplementation(() => new Promise((resolve) => { finish = () => resolve({} as never); }) as never);
    const { unmount } = render(
      <MemoryRouter>
        <ToastProvider><DeleteAnimal groupId={7} animal={animal()} onDeleted={onDeleted} /></ToastProvider>
      </MemoryRouter>,
    );
    await click('Delete Juniper');
    await userEvent.click(dialog('Delete Juniper?').getByRole('button', { name: 'Delete Juniper' }));
    unmount();
    finish();
    await new Promise((resolve) => setTimeout(resolve));
    expect(onDeleted).not.toHaveBeenCalled();
  });
});

describe('AnimalFormPage: ending a quarantine', () => {
  const sheet = () => dialog('End bite quarantine?');
  const leave = async (start = '2026-12-01', end = '2026-12-11') => {
    stored = inQuarantine(start, end);
    await edit();
    await pickStatus('available');
    await save();
  };

  it.each([
    ['the planned day once that has passed', '2026-12-01', '2026-12-11', '2026-12-11'],
    ['today before that', '2026-12-10', '2026-12-21', TODAY],
  ])('offers %s', async (_, start, end, offered) => {
    await leave(start, end);
    expect(sheet().getByLabelText('Quarantine ended')).toHaveValue(offered);
    expect(animalsApi.update).not.toHaveBeenCalled();
  });

  it('saves the day it ended', async () => {
    await leave();
    await userEvent.click(sheet().getByRole('button', { name: 'End quarantine' }));
    await saved();
    expect(sentUpdate()).toMatchObject({ status: 'available', quarantine_end_date: '2026-12-11' });
  });

  it('keeps the day for another try when saving fails', async () => {
    vi.mocked(animalsApi.update).mockImplementationOnce(refuse);
    await leave();
    fireEvent.change(sheet().getByLabelText('Quarantine ended'), { target: { value: '2026-12-09' } });
    await userEvent.click(sheet().getByRole('button', { name: 'End quarantine' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await saved();
    expect(vi.mocked(animalsApi.update).mock.calls[1][2]).toMatchObject({ quarantine_end_date: '2026-12-09' });
  });

  it('refuses an end after today', async () => {
    await leave();
    fireEvent.change(sheet().getByLabelText('Quarantine ended'), { target: { value: '2027-01-04' } });
    await userEvent.click(sheet().getByRole('button', { name: 'End quarantine' }));
    expect(sheet().getByRole('alert')).toHaveTextContent("This date can't be later than today.");
    expect(animalsApi.update).not.toHaveBeenCalled();
  });

  it('refuses an end before the bite date', async () => {
    await leave();
    fireEvent.change(sheet().getByLabelText('Quarantine ended'), { target: { value: '2026-11-30' } });
    await userEvent.click(sheet().getByRole('button', { name: 'End quarantine' }));
    expect(sheet().getByRole('alert')).toHaveTextContent("It can't end before the bite date.");
    expect(animalsApi.update).not.toHaveBeenCalled();
  });

  it('puts the quarantine back on Keep in quarantine', async () => {
    await leave();
    await userEvent.click(sheet().getByRole('button', { name: 'Keep in quarantine' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(status()).toHaveValue('bite_quarantine');
    expect(field(/^Bite date/)).toHaveValue('2026-12-01');
    expect(field('Quarantine ends')).toHaveValue('2026-12-11');
    expect(field('Permission to work')).toHaveValue('requested');
    expect(field(/^What happened/)).toHaveValue('Nipped.');
    expect(animalsApi.update).not.toHaveBeenCalled();
  });

  it('sends nothing on Cancel', async () => {
    await leave();
    await userEvent.click(sheet().getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(status()).toHaveValue('available');
    expect(animalsApi.update).not.toHaveBeenCalled();
  });
});

describe('AnimalFormPage: photo', () => {
  const pick = (file: File) => fireEvent.change(screen.getByLabelText('Photo', { selector: 'input' }), { target: { files: [file] } });
  const photo = () => screen.getByRole('img', { name: 'The main photo' });

  it('refuses another type of file, and one over 10 MB', async () => {
    await edit();
    pick(new File(['x'], 'walk.heic', { type: 'image/heic' }));
    expect(await screen.findByText(/file type is not supported/)).toBeInTheDocument();
    const big = new File(['x'], 'walk.jpg', { type: 'image/jpeg' });
    Object.defineProperty(big, 'size', { value: 10 * 1024 * 1024 + 1 });
    pick(big);
    expect(await screen.findByText(/too big/)).toBeInTheDocument();
    expect(animalsApi.uploadImage).not.toHaveBeenCalled();
  });

  it('uploads a photo, which is saved with the animal', async () => {
    await edit();
    pick(new File(['x'], 'walk.jpg', { type: 'image/jpeg' }));
    await waitFor(() => expect(photo()).toHaveAttribute('src', '/new.jpg'));
    expect(animalsApi.update).not.toHaveBeenCalled();
    await save();
    await saved();
    expect(sentUpdate().image_url).toBe('/new.jpg');
  });

  describe('editing the one that was just added', () => {
    const original = new File(['x'], 'walk.jpg', { type: 'image/jpeg' });
    const quarter = { x: 0, y: 0, width: 50, height: 50 };
    const add = async () => {
      let uploaded = 0;
      vi.mocked(animalsApi.uploadImage).mockImplementation(() => answer({ url: `/new${++uploaded}.jpg` }));
      await renderForm();
      expect(screen.queryByRole('button', { name: 'Edit photo' })).not.toBeInTheDocument();
      pick(original);
      await screen.findByRole('button', { name: 'Edit photo' });
      await click('Edit photo');
    };

    it('uses the edited one, and starts from the original again the next time', async () => {
      await add();
      await click('Crop to a quarter');
      await click('Done');
      await waitFor(() => expect(photo()).toHaveAttribute('src', '/new2.jpg'));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(makePicture).toHaveBeenLastCalledWith(original, expect.objectContaining({ area: quarter }));

      await click('Edit photo');
      await click('Rotate');
      await click('Done');
      await waitFor(() => expect(photo()).toHaveAttribute('src', '/new3.jpg'));
      expect(makePicture).toHaveBeenLastCalledWith(original, expect.objectContaining({ turns: 3 }));
    });

    it('keeps the editor and its edits when a tablet is turned', async () => {
      let isDesktop = false;
      const listeners = new Set<() => void>();
      vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
        get matches() { return isDesktop; },
        media: query,
        addEventListener: (_: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
      }) as unknown as MediaQueryList);
      await add();
      await click('Crop to a quarter');
      act(() => {
        isDesktop = true;
        listeners.forEach((listener) => listener());
      });
      await click('Done');
      await waitFor(() => expect(photo()).toHaveAttribute('src', '/new2.jpg'));
      expect(makePicture).toHaveBeenLastCalledWith(original, expect.objectContaining({ area: quarter }));
      expect(screen.getByRole('button', { name: 'Edit photo' })).toBeInTheDocument();
    });

    it('uploads nothing when nothing was changed', async () => {
      await add();
      await click('Done');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(animalsApi.uploadImage).toHaveBeenCalledOnce();
    });

    it('asks before it throws edits away', async () => {
      await add();
      await click('Flip');
      await userEvent.click(dialog('Edit photo').getByRole('button', { name: 'Cancel' }));
      expect(screen.getByText('Close without keeping your edits?')).toBeInTheDocument();
      await click('Discard');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(photo()).toHaveAttribute('src', '/new1.jpg');
    });

    it('stays open with the edits when the upload fails', async () => {
      await add();
      await click('Crop to a quarter');
      vi.mocked(animalsApi.uploadImage).mockImplementationOnce(dropConnection);
      await click('Done');
      expect(await screen.findByText(/The photo wasn't added/)).toBeInTheDocument();
      expect(photo()).toHaveAttribute('src', '/new1.jpg');
      await click('Done');
      await waitFor(() => expect(photo()).toHaveAttribute('src', '/new2.jpg'));
      expect(makePicture).toHaveBeenLastCalledWith(original, expect.objectContaining({ area: quarter }));
    });
  });

  it('picks one of the animal\'s photos, which counts on saving', async () => {
    stored = animal({ image_url: '/1.jpg' });
    vi.mocked(animalsApi.getImages).mockImplementation(() =>
      answer([{ id: 1, image_url: '/1.jpg', caption: 'Nap', is_profile_picture: true }, { id: 2, image_url: '/2.jpg', caption: 'Walk' }]));
    await edit();
    await click("Pick from Juniper's photos");
    await userEvent.click(await dialog("Juniper's photos").findByRole('button', { name: 'Walk' }));
    expect(photo()).toHaveAttribute('src', '/2.jpg');
    expect(animalsApi.update).not.toHaveBeenCalled();
    expect(animalsApi.setProfilePicture).not.toHaveBeenCalled();
    await save();
    await saved();
    expect(sentUpdate().image_url).toBe('/2.jpg');
  });
});

describe('UnsavedScripts', () => {
  const onChanged = vi.fn();
  const onClose = vi.fn();
  const renderNotice = (has: Script[]) =>
    render(
      <ToastProvider>
        <UnsavedScripts groupId={7} animal={animal({ scripts: has })} scriptIds={[1, 2]} onChanged={onChanged} onClose={onClose} />
      </ToastProvider>,
    );

  it('saves the scripts the animal is missing, then closes', async () => {
    stored = animal({ scripts: scriptsOf(1) });
    const fresh = animal({ scripts: scriptsOf(1, 2) });
    vi.mocked(scriptsApi.setAnimalScripts).mockImplementation(() => {
      stored = fresh;
      return answer({});
    });
    renderNotice(scriptsOf(1));
    await click('Try again');
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(scriptsApi.setAnimalScripts).toHaveBeenCalledWith(7, 5, [1, 2]);
    expect(onChanged).toHaveBeenCalledWith(fresh);
  });

  it('shows nothing once the animal has them all', () => {
    renderNotice(scriptsOf(1, 2));
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.queryByText(/weren't saved/)).not.toBeInTheDocument();
  });
});
