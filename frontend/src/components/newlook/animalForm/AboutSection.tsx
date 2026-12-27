import React from 'react';
import Field from '../Field';
import Section from './Section';
import type { SectionProps } from './sectionProps';

const MAX_DESCRIPTION = 1000;
const MAX_TRAINER_NOTES = 2000;

const AboutSection: React.FC<Pick<SectionProps, 'draft' | 'change'>> = ({ draft: { description, trainerNotes }, change }) => (
  <Section title="About">
    <Field id="animal-description" label="Description" count={{ now: description.length, max: MAX_DESCRIPTION }}>
      {(control) => (
        <textarea
          {...control}
          rows={3}
          maxLength={MAX_DESCRIPTION}
          placeholder="Personality, care needs or history"
          value={description}
          onChange={(e) => change({ description: e.target.value })}
        />
      )}
    </Field>
    <Field
      id="animal-trainer-notes"
      label="Meet with trainer notes"
      count={{ now: trainerNotes.length, max: MAX_TRAINER_NOTES }}
      hint="Shown folded under About on the animal's page."
    >
      {(control) => (
        <textarea
          {...control}
          rows={2}
          maxLength={MAX_TRAINER_NOTES}
          placeholder="Notes for trainer meetings"
          value={trainerNotes}
          onChange={(e) => change({ trainerNotes: e.target.value })}
        />
      )}
    </Field>
  </Section>
);

export default AboutSection;
