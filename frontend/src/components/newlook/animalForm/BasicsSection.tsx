import React, { useState } from 'react';
import { CheckIcon } from '../icons';
import { withAge, withBirthDate } from './draft';
import Field from './Field';
import SameName from './SameName';
import Section from './Section';
import { fieldId } from './sectionProps';
import type { SectionProps } from './sectionProps';

interface BasicsSectionProps extends SectionProps {
  groupId: number;
  animalId?: number;
}

const digits = (text: string) => text.replace(/\D/g, '').slice(0, 2);

const BasicsSection: React.FC<BasicsSectionProps> = ({ groupId, animalId, draft, saved, problems, today, change }) => {
  const [byBirthDate, setByBirthDate] = useState(false);
  const { name, species, breed, years, months, birthDate, arrival, returned } = draft;
  const ageError = problems.age && <span id="animal-age-problem" className="nl-animal-form__problem" role="alert">{problems.age}</span>;
  const ageProps = problems.age ? { 'aria-invalid': true, 'aria-describedby': 'animal-age-problem' } : {};

  return (
    <Section title="Basics">
      <Field id={fieldId('name')} label="Name" required hint="The name volunteers see" problem={problems.name}>
        {(control) => <input {...control} type="text" autoComplete="off" value={name} onChange={(e) => change({ name: e.target.value })} />}
      </Field>
      <SameName groupId={groupId} animalId={animalId} name={name} />
      <div className="nl-fields__row">
        <Field id="animal-species" label="Species">
          {(control) => <input {...control} type="text" autoComplete="off" value={species} onChange={(e) => change({ species: e.target.value })} />}
        </Field>
        <Field id="animal-breed" label="Breed">
          {(control) => <input {...control} type="text" autoComplete="off" value={breed} onChange={(e) => change({ breed: e.target.value })} />}
        </Field>
      </div>

      <div className="nl-field" role="group" aria-labelledby="animal-age-label">
        <div className="nl-animal-form__labels">
          <span id="animal-age-label" className="nl-field__label">Age</span>
          <button type="button" className="nl-text-button" onClick={() => setByBirthDate(!byBirthDate)}>
            {byBirthDate ? 'Use years and months instead' : 'Use a birth date instead'}
          </button>
        </div>
        {byBirthDate ? (
          <Field id={fieldId('age')} label="Birth date" hint="An estimate is fine.">
            {(control) => (
              <input {...control} {...ageProps} type="date" max={today} value={birthDate} onChange={(e) => change(withBirthDate(draft, e.target.value))} />
            )}
          </Field>
        ) : (
          <div className="nl-fields__row">
            <Field id={fieldId('age')} label="Years">
              {(control) => (
                <input {...control} {...ageProps} type="text" inputMode="numeric" autoComplete="off" value={years} onChange={(e) => change(withAge(draft, saved, digits(e.target.value), months, today))} />
              )}
            </Field>
            <Field id="animal-months" label="Months">
              {(control) => (
                <input {...control} {...ageProps} type="text" inputMode="numeric" autoComplete="off" value={months} onChange={(e) => change(withAge(draft, saved, years, digits(e.target.value), today))} />
              )}
            </Field>
          </div>
        )}
        {ageError}
      </div>

      <Field id={fieldId('arrival')} label="Date in shelter" hint="Counts the days at the shelter. Leave it empty for today." problem={problems.arrival}>
        {(control) => <input {...control} type="date" max={today} value={arrival} onChange={(e) => change({ arrival: e.target.value })} />}
      </Field>
      <label className="nl-animal-form__tick">
        <input type="checkbox" checked={returned} aria-describedby="animal-returned-hint" onChange={(e) => change({ returned: e.target.checked })} />
        <span className="nl-tick-box" aria-hidden="true"><CheckIcon /></span>
        <span>
          Adopted before and returned
          <span id="animal-returned-hint" className="nl-field__hint">Tick this if the animal was adopted out and came back.</span>
        </span>
      </label>
    </Section>
  );
};

export default BasicsSection;
