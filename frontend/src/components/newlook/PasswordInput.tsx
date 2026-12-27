import React, { useState } from 'react';
import Field from './Field';

interface PasswordInputProps {
  id: string;
  label: string;
  required?: boolean;
  autoComplete: 'current-password' | 'new-password';
  hint?: string;
  problem?: string;
  value: string;
  readOnly: boolean;
  onChange: (value: string) => void;
}

// A password field that can show what was typed.
const PasswordInput: React.FC<PasswordInputProps> = ({ id, label, required, autoComplete, hint, problem, value, readOnly, onChange }) => {
  const [isShown, setIsShown] = useState(false);
  return (
    <Field id={id} label={label} required={required} hint={hint} problem={problem}>
      {(control) => (
        <span className="nl-field__clearable nl-password">
          <input
            {...control}
            type={isShown ? 'text' : 'password'}
            autoComplete={autoComplete}
            autoCapitalize="none"
            spellCheck={false}
            value={value}
            readOnly={readOnly}
            onChange={(e) => onChange(e.target.value)}
          />
          <button
            type="button"
            className="nl-field__clear"
            aria-label={`${isShown ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
            onClick={() => setIsShown(!isShown)}
          >
            {isShown ? 'Hide' : 'Show'}
          </button>
        </span>
      )}
    </Field>
  );
};

export default PasswordInput;
