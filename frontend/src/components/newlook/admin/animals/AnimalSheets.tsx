import React, { useRef, useState } from 'react';
import axios from 'axios';
import { animalsApi } from '../../../../api/client';
import type { Animal, Group } from '../../../../api/client';
import { statusLabel } from '../../animal/facts';
import BottomSheet from '../../BottomSheet';
import Chip from '../../Chip';
import Notice from '../../Notice';
import { ANIMAL_SHOWS } from '../../../../utils/animalFilters';
import ChangeSheet from '../ChangeSheet';
import { useChange } from '../useChange';
import { count, isShown, showLabel, STATUSES } from './adminAnimals';
import type { AdminAnimalFilters } from './adminAnimals';

const names = new Intl.ListFormat('en-US');
// "Juniper, Tater and 3 more", so nobody changes one they can't see.
const nameThem = (animals: Animal[]) =>
  names.format(animals.length > 6
    ? [...animals.slice(0, 5).map(({ name }) => name), `${animals.length - 5} more`]
    : animals.map(({ name }) => name));

export type BulkChange = 'status' | 'move' | 'archive';

interface BulkSheetProps {
  what: BulkChange;
  animals: Animal[];
  groups: Group[];
  onChanged: () => void;
  onDone: () => void;
  onClose: () => void;
}

// Changes all that are selected at once: their status or their group.
export const BulkSheet: React.FC<BulkSheetProps> = ({ what, animals, groups, onChanged, onDone, onClose }) => {
  const change = useChange(onChanged);
  const [status, setStatus] = useState(what === 'archive' ? 'archived' : '');
  const [groupId, setGroupId] = useState<number | null>(null);
  const [problem, setProblem] = useState<string>();
  const some = count(animals.length);
  const are = animals.length === 1 ? 'is' : 'are';

  const save = async () => {
    const group = groups.find(({ id }) => id === groupId);
    if (what === 'move' ? !group : !status) {
      setProblem(what === 'move' ? 'Choose a group.' : 'Choose a status.');
      return;
    }
    const done = await change.run(
      () => animalsApi.bulkUpdate(animals.map(({ id }) => id), group?.id, status || undefined),
      {
        done: group ? `${some} ${are} now in ${group.name}`
          : what === 'archive' ? `${some} ${are} archived`
            : `${some} now ${animals.length === 1 ? 'has' : 'have'} the status ${statusLabel(status)}`,
        failed: `${some} ${animals.length === 1 ? "wasn't" : "weren't"} changed.`,
      },
    );
    if (done) onDone();
  };
  const pick = (set: () => void) => {
    if (change.busy) return;
    set();
    setProblem(undefined);
    change.clear();
  };
  const problemId = 'bulk-problem';

  return (
    <ChangeSheet
      title={{ status: 'Change status', move: 'Move to a group', archive: `Archive ${some}?` }[what]}
      subtitle={what === 'archive' ? undefined : some}
      save={what === 'archive' ? ['Archive', 'Archiving…'] : what === 'move' ? [`Move ${some}`, 'Moving…'] : [`Change ${some}`, 'Changing…']}
      danger={what === 'archive'}
      change={change}
      onSave={save}
      onClose={onClose}
    >
      <p className="nl-sheet-text">{nameThem(animals)}</p>
      {what === 'archive' && (
        <p className="nl-sheet-text">
          Archived animals are for those that left. Their pages and notes stay, and you can change the status back.
        </p>
      )}
      {what === 'status' && (
        <fieldset className="nl-field" aria-describedby={problem && problemId}>
          <legend className="nl-field__label">New status</legend>
          <div className="nl-chips">
            {STATUSES.map((one) => (
              <Chip key={one} type="radio" name="status" checked={status === one} onChange={() => pick(() => setStatus(one))}>
                {statusLabel(one)}
              </Chip>
            ))}
          </div>
        </fieldset>
      )}
      {what === 'move' && (
        <fieldset className="nl-field" aria-describedby={problem && problemId}>
          <legend className="nl-field__label">New group</legend>
          <div className="nl-chips">
            {groups.map(({ id, name }) => (
              <Chip key={id} type="radio" name="group" checked={groupId === id} onChange={() => pick(() => setGroupId(id))}>{name}</Chip>
            ))}
          </div>
        </fieldset>
      )}
      {problem && <span id={problemId} className="nl-field__problem" role="alert">{problem}</span>}
      {status === 'bite_quarantine' && (
        <Notice tone="okay">
          <p>The quarantine starts today. Write down what happened, or change its dates, by editing each animal.</p>
        </Notice>
      )}
    </ChangeSheet>
  );
};

interface AdminFilterSheetProps {
  filters: AdminAnimalFilters;
  animals: Animal[];
  groups: Group[];
  onApply: (filters: AdminAnimalFilters) => void;
  onClose: () => void;
}

export const AdminFilterSheet: React.FC<AdminFilterSheetProps> = ({ filters, animals, groups, onApply, onClose }) => {
  const [draft, setDraft] = useState(filters);
  return (
    <BottomSheet
      isOpen
      onClose={onClose}
      title="Filter the animals"
      action={
        <button
          type="button"
          className="nl-text-button"
          disabled={draft.show === 'active' && draft.group === null}
          onClick={() => setDraft({ ...draft, show: 'active', group: null })}
        >
          Clear all
        </button>
      }
      footer={
        <button type="button" className="nl-button nl-button--main" onClick={() => onApply(draft)}>
          Show {count(animals.filter((animal) => isShown(animal, draft)).length)}
        </button>
      }
    >
      <div className="nl-fields">
        <fieldset className="nl-field">
          <legend className="nl-field__label">Status</legend>
          <div className="nl-chips">
            {ANIMAL_SHOWS.map((show) => (
              <Chip key={show} type="radio" name="show" checked={draft.show === show} onChange={() => setDraft({ ...draft, show })}>
                {showLabel(show)}
              </Chip>
            ))}
          </div>
        </fieldset>
        {groups.length > 1 && (
          <fieldset className="nl-field">
            <legend className="nl-field__label">Group</legend>
            <div className="nl-chips">
              <Chip type="radio" name="group" checked={draft.group === null} onChange={() => setDraft({ ...draft, group: null })}>All groups</Chip>
              {groups.map(({ id, name }) => (
                <Chip key={id} type="radio" name="group" checked={draft.group === id} onChange={() => setDraft({ ...draft, group: id })}>{name}</Chip>
              ))}
            </div>
          </fieldset>
        )}
      </div>
    </BottomSheet>
  );
};

// The rows of a refused file that the API found a problem in.
const rowProblems = (error: unknown): string[] => {
  const errors: unknown = axios.isAxiosError(error) ? error.response?.data?.errors : undefined;
  return Array.isArray(errors) ? errors.map(String) : [];
};

export const ImportSheet: React.FC<{ groups: Group[]; onChanged: () => void; onClose: () => void }> = ({ groups, onChanged, onClose }) => {
  const change = useChange(onChanged);
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string>();
  const [skipped, setSkipped] = useState<string[]>([]);
  const [imported, setImported] = useState<number | null>(null);

  const send = async () => {
    if (!file) {
      setProblem('Choose a CSV file.');
      return;
    }
    setSkipped([]);
    let answer: { count: number; warnings?: string[] } | undefined;
    const done = await change.run(
      async () => {
        try {
          ({ data: answer } = await animalsApi.importCSV(file));
        } catch (error) {
          setSkipped(rowProblems(error));
          throw error;
        }
      },
      { failed: 'Nothing was imported.' },
    );
    if (!done || !answer) return;
    setSkipped(answer.warnings ?? []);
    setImported(answer.count);
  };

  const rows = skipped.length > 0 && (
    <Notice tone="okay" title={`${skipped.length} ${skipped.length === 1 ? 'row was' : 'rows were'} left out`}>
      <ul className="nl-admin-animals__problems">{skipped.map((row) => <li key={row}>{row}</li>)}</ul>
    </Notice>
  );

  if (imported !== null) {
    return (
      <BottomSheet
        isOpen
        onClose={onClose}
        title="Import animals"
        footer={<button type="button" className="nl-button nl-button--main" onClick={onClose}>Done</button>}
      >
        <div className="nl-fields">
          <Notice tone="info" role="alert"><p>{count(imported)} added.</p></Notice>
          {rows}
        </div>
      </BottomSheet>
    );
  }
  return (
    <ChangeSheet title="Import animals" save={['Import', 'Importing…']} change={change} onSave={send} onClose={onClose}>
      <p className="nl-sheet-text">
        A CSV file with one animal in each row. The first row names the columns: <strong>group_id</strong> and <strong>name</strong>,
        and if you have them species, breed, age, estimated_birth_date, description, trainer_notes, status and image_url.
      </p>
      <p className="nl-sheet-text">
        The group_id is a number: {names.format(groups.map(({ id, name }) => `${id} for ${name}`))}.
      </p>
      <input
        ref={fileRef}
        type="file"
        hidden
        accept=".csv,text/csv"
        aria-label="CSV file"
        onChange={(e) => {
          setFile(e.target.files?.[0] ?? null);
          e.target.value = ''; // so the same one can be picked again
          setProblem(undefined);
          setSkipped([]);
          change.clear();
        }}
      />
      <button type="button" className="nl-button" disabled={change.busy} onClick={() => fileRef.current?.click()}>
        {file ? file.name : 'Choose a file'}
      </button>
      {problem && <span className="nl-field__problem" role="alert">{problem}</span>}
      {rows}
    </ChangeSheet>
  );
};
