import React, { useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

interface TimeFieldProps {
  label: string;
  // "HH:MM", or empty.
  value: string;
  onChange: (value: string) => void;
  // What it starts with when someone sets it.
  suggest: () => string;
  hint?: string;
  disabled: boolean;
}

// A time that may be left out. While it is, this is a button: Safari shows
// "12:30 PM" in an empty time input, and keeps it empty until someone has
// changed every part of that.
const TimeField: React.FC<TimeFieldProps> = ({ label, value, onChange, suggest, hint, disabled }) => {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  // It can be empty for a moment while someone retypes it.
  const [isEditing, setIsEditing] = useState(false);

  const start = () => {
    // iOS only opens the picker for a focus that happens during the tap.
    flushSync(() => {
      setIsEditing(true);
      onChange(suggest());
    });
    inputRef.current?.focus();
  };

  return (
    <div className="nl-field">
      <label id={`${id}-label`} htmlFor={id} className="nl-field__label">{label}</label>
      {value || isEditing ? (
        <input
          ref={inputRef}
          id={id}
          className="nl-field__input"
          type="time"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => setIsEditing(true)}
          onBlur={() => setIsEditing(false)}
        />
      ) : (
        <button
          type="button"
          id={id}
          className="nl-field__input nl-when__unset"
          aria-labelledby={`${id}-label ${id}-unset`}
          disabled={disabled}
          onClick={start}
        >
          <span id={`${id}-unset`}>Set time</span>
        </button>
      )}
      {hint && <p className="nl-field__hint">{hint}</p>}
    </div>
  );
};

export default TimeField;
