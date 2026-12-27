import { useId } from 'react';
import { CheckIcon } from '../icons';

interface ChoicesProps<T extends string> {
  legend: string;
  // For a legend that a heading beside it already shows.
  hideLegend?: boolean;
  options: [T, string][];
  // Null when none of them is chosen.
  value: T | null;
  disabled?: boolean;
  onChange: (value: T) => void;
}

// One choice out of two or three, side by side.
function Choices<T extends string>({ legend, hideLegend, options, value, disabled, onChange }: ChoicesProps<T>) {
  const name = useId();
  return (
    <fieldset className="nl-regular__choices" disabled={disabled}>
      <legend className={hideLegend ? 'nl-visually-hidden' : 'nl-card__label'}>{legend}</legend>
      <div className="nl-regular__options">
        {options.map(([option, label]) => (
          <label key={option} className="nl-regular__option">
            <input type="radio" name={name} checked={value === option} onChange={() => onChange(option)} />
            {value === option && <CheckIcon />}
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export default Choices;
