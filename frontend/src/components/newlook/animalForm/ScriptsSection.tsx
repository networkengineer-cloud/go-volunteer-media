import React, { useState } from 'react';
import type { Script } from '../../../api/client';
import ChooseScriptsSheet from './ChooseScriptsSheet';
import { fileKind } from '../fileKind';
import { FileIcon, PlusIcon } from '../icons';
import Notice from '../Notice';
import Section from './Section';

interface ScriptsSectionProps {
  groupName: string;
  // The animal's, if it has one yet.
  name: string;
  // The group's. Null while they load.
  scripts: Script[] | null;
  failed: boolean;
  chosen: number[];
  saveLabel: string;
  onRetry: () => void;
  onChange: (scriptIds: number[]) => void;
}

const ScriptsSection: React.FC<ScriptsSectionProps> = ({ groupName, name, scripts, failed, chosen, saveLabel, onRetry, onChange }) => {
  const [choosing, setChoosing] = useState(false);
  const chosenScripts = scripts?.filter(({ id }) => chosen.includes(id)) ?? [];

  return (
    <Section title="Scripts">
      <span className="nl-field__hint">Scripts from the group's Scripts page that volunteers should use with {name || 'this animal'}.</span>
      {failed ? (
        <div className="nl-animal-form__failed">
          <span>Couldn't load the scripts.</span>
          <button type="button" className="nl-text-button" onClick={onRetry}>Try again</button>
        </div>
      ) : !scripts ? (
        <span className="nl-field__hint" role="status">Loading…</span>
      ) : scripts.length === 0 ? (
        <Notice tone="info">
          <p>{groupName} has no scripts yet. When a group admin adds one on the Scripts page, you can choose it here.</p>
        </Notice>
      ) : (
        <>
          {chosenScripts.length === 0 ? (
            <span className="nl-field__hint">None chosen yet.</span>
          ) : (
            <ul className="nl-animal-form__files">
              {chosenScripts.map(({ id, title, file_name }) => (
                <li key={id} className="nl-animal-form__file">
                  <FileIcon />
                  <span className="nl-animal-form__file-name">
                    {title}
                    <span className="nl-card__meta">{fileKind(file_name)}</span>
                  </span>
                  <button
                    type="button"
                    className="nl-text-button nl-text-button--danger"
                    aria-label={`Remove ${title}`}
                    onClick={() => onChange(chosen.filter((c) => c !== id))}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="nl-button" onClick={() => setChoosing(true)}>
            {chosenScripts.length === 0 && <PlusIcon />}
            Choose scripts
          </button>
        </>
      )}
      {scripts && choosing && (
        <ChooseScriptsSheet
          name={name}
          scripts={scripts}
          chosen={chosen}
          saveLabel={saveLabel}
          onChoose={(ids) => {
            onChange(ids);
            setChoosing(false);
          }}
          onClose={() => setChoosing(false)}
        />
      )}
    </Section>
  );
};

export default ScriptsSection;
