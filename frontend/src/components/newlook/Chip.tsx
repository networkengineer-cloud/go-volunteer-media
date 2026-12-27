import React from 'react';

interface ChipProps {
  type: 'radio' | 'checkbox';
  name: string;
  checked: boolean;
  onChange: () => void;
  children: string;
}

// One of the choices in a sheet.
const Chip: React.FC<ChipProps> = ({ type, name, checked, onChange, children }) => (
  <label className="nl-chip">
    <input type={type} name={name} checked={checked} onChange={onChange} />
    {children}
  </label>
);

export default Chip;
