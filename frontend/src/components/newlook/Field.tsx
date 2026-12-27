import React from 'react';
import './controls.css';

interface ControlProps {
  id: string;
  className: string;
  'aria-invalid'?: true;
  'aria-describedby'?: string;
}

interface FieldProps {
  // Of the control, for the label and to focus it when something is wrong.
  id: string;
  label: string;
  required?: boolean;
  // How long the text is, and may be.
  count?: { now: number; max: number };
  hint?: React.ReactNode;
  problem?: string;
  children: (control: ControlProps) => React.ReactNode;
}

// A labelled control with its hint, or what is wrong with it.
const Field: React.FC<FieldProps> = ({ id, label, required, count, hint, problem, children }) => {
  const describedBy = [problem && `${id}-problem`, hint && `${id}-hint`].filter(Boolean).join(' ');
  return (
    <div className="nl-field">
      <div className="nl-field__labels">
        <label className="nl-field__label" htmlFor={id}>
          {label}
          {required && <span className="nl-field__quiet"> (required)</span>}
        </label>
        {count && <span className="nl-field__quiet">{count.now}/{count.max}</span>}
      </div>
      {children({
        id,
        className: 'nl-field__input',
        ...(problem && { 'aria-invalid': true }),
        ...(describedBy && { 'aria-describedby': describedBy }),
      })}
      {problem && <span id={`${id}-problem`} className="nl-field__problem" role="alert">{problem}</span>}
      {hint && <span id={`${id}-hint`} className="nl-field__hint">{hint}</span>}
    </div>
  );
};

export default Field;
