import React, { useId, useState } from 'react';
import type { Animal } from '../../../api/client';

interface AnimalPickerProps {
  label: string;
  placeholder: string;
  // Null while they load.
  animals: Animal[] | null;
  value: number | undefined;
  onChange: (id: number | undefined) => void;
  // List every name from the start, rather than only what matches the search.
  listAll?: boolean;
  // Keeps the chosen animal.
  disabled?: boolean;
}

const MAX_MATCHES = 8;

// Finds an animal by name.
const AnimalPicker: React.FC<AnimalPickerProps> = ({
  label, placeholder, animals, value, onChange, listAll = false, disabled = false,
}) => {
  const inputId = useId();
  const [search, setSearch] = useState('');
  const chosen = value !== undefined ? animals?.find((a) => a.id === value) : undefined;
  // Someone may have changed the number in the address to an animal of another group.
  const chosenName = value === undefined ? undefined : (chosen?.name ?? (animals ? 'Unknown animal' : 'Loading…'));

  const wanted = search.trim().toLowerCase();
  const matches = (animals ?? [])
    .filter((a) => a.name.toLowerCase().includes(wanted))
    .sort((a, b) => a.name.localeCompare(b.name));
  const shown = listAll ? matches : matches.slice(0, MAX_MATCHES);
  const isOpen = chosenName === undefined && (listAll || wanted !== '');

  return (
    <div className="nl-field">
      <label htmlFor={inputId} className="nl-field__label">{label}</label>
      <span className="nl-field__clearable">
        <input
          id={inputId}
          className="nl-field__input"
          type="text"
          autoComplete="off"
          placeholder={placeholder}
          value={chosenName ?? search}
          readOnly={chosenName !== undefined}
          onChange={(e) => setSearch(e.target.value)}
        />
        {chosenName !== undefined && (
          <button
            type="button"
            className="nl-field__clear"
            disabled={disabled}
            onClick={() => {
              setSearch('');
              onChange(undefined);
            }}
          >
            Change
          </button>
        )}
      </span>
      {isOpen && (
        <ul className="nl-chips nl-chips--scroll" aria-label={`${label} matches`}>
          {shown.map((animal) => (
            <li key={animal.id}>
              <button type="button" className="nl-chip" onClick={() => onChange(animal.id)}>
                {animal.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      {isOpen && shown.length === 0 && (
        <p className="nl-field__hint" role="status">{animals ? 'No animal with that name' : 'Loading animals…'}</p>
      )}
    </div>
  );
};

export default AnimalPicker;
