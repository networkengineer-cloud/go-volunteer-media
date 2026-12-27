import React from 'react';
import './controls.css';

interface SwitchProps {
  label: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

const Switch: React.FC<SwitchProps> = ({ label, hint, checked, disabled, onChange }) => (
  <label className="nl-switch">
    <span className="nl-switch__text">
      <strong>{label}</strong>
      <span className="nl-field__hint">{hint}</span>
    </span>
    <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
  </label>
);

export default Switch;
