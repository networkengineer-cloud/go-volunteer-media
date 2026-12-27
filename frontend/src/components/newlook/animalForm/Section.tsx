import React, { useId } from 'react';

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => {
  const id = useId();
  return (
    <section className="nl-card nl-animal-form__section" aria-labelledby={id}>
      <h2 id={id} className="nl-animal-form__title">{title}</h2>
      {children}
    </section>
  );
};

export default Section;
