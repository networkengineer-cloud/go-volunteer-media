import React from 'react';
import { SearchIcon } from './icons';
import './controls.css';

interface SearchFieldProps {
  // "Search scripts"
  label: string;
  className?: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
}

const SearchField: React.FC<SearchFieldProps> = ({ label, className = '', value, onChange, onBlur }) => (
  <label className={`nl-search ${className}`}>
    <SearchIcon />
    <input
      type="search"
      className="nl-field__input"
      placeholder={label}
      aria-label={label}
      autoComplete="off"
      enterKeyHint="search"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onBlur}
      // Closes a phone's keyboard, which covers the list.
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  </label>
);

export default SearchField;
