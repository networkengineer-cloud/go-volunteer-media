import React, { useState } from 'react';
import type { Script } from '../../../api/client';
import BottomSheet from '../BottomSheet';
import { CheckIcon, SearchIcon } from '../icons';
import { fileKind } from './files';

interface ChooseScriptsSheetProps {
  name: string;
  scripts: Script[];
  chosen: number[];
  // The form's button, which saves them.
  saveLabel: string;
  onChoose: (scriptIds: number[]) => void;
  onClose: () => void;
}

// "What to do on a walk. PDF."
const about = ({ description, file_name }: Script) => {
  const text = description.trim();
  return `${text}${text && !/[.!?]$/.test(text) ? '.' : ''} ${fileKind(file_name)}.`.trim();
};

// Ticks the group's scripts for an animal. It only changes the form.
const ChooseScriptsSheet: React.FC<ChooseScriptsSheetProps> = ({ name, scripts, chosen, saveLabel, onChoose, onClose }) => {
  const [search, setSearch] = useState('');
  const [ticked, setTicked] = useState(() => chosen.filter((id) => scripts.some((script) => script.id === id)));
  const wanted = search.trim().toLowerCase();
  const shown = scripts.filter(({ title, description }) => `${title}\n${description}`.toLowerCase().includes(wanted));

  return (
    <BottomSheet
      isOpen
      onClose={onClose}
      title={name ? `Choose scripts for ${name}` : 'Choose scripts'}
      action={<button type="button" className="nl-text-button" onClick={onClose}>Cancel</button>}
      footer={
        <>
          <p className="nl-field__hint nl-choose-scripts__hint">They're saved with {name || 'the animal'} when you tap {saveLabel}.</p>
          <button type="button" className="nl-button nl-button--main" onClick={() => onChoose(ticked)}>
            {ticked.length === 0 ? 'Use no scripts' : `Use ${ticked.length} ${ticked.length === 1 ? 'script' : 'scripts'}`}
          </button>
        </>
      }
    >
      <label className="nl-choose-scripts__search">
        <SearchIcon />
        <input
          type="search"
          className="nl-field__input"
          placeholder="Search scripts"
          aria-label="Search scripts"
          enterKeyHint="search"
          autoComplete="off"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </label>
      {shown.length === 0 && <p className="nl-sheet-text" role="status">No scripts match “{search.trim()}”.</p>}
      <div role="group" aria-label="Scripts">
        {shown.map((script) => {
          const isTicked = ticked.includes(script.id);
          return (
            <label key={script.id} className="nl-choose-scripts__script">
              <input
                type="checkbox"
                aria-describedby={`script-${script.id}-about`}
                checked={isTicked}
                onChange={() => setTicked(isTicked ? ticked.filter((id) => id !== script.id) : [...ticked, script.id])}
              />
              <span className="nl-tick-box" aria-hidden="true"><CheckIcon /></span>
              <span>
                <span className="nl-choose-scripts__title">{script.title}</span>
                <span id={`script-${script.id}-about`} className="nl-field__hint">{about(script)}</span>
              </span>
            </label>
          );
        })}
      </div>
    </BottomSheet>
  );
};

export default ChooseScriptsSheet;
