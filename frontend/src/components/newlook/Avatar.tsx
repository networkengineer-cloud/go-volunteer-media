import React from 'react';
import type { User } from '../../api/client';

type Person = Pick<User, 'username' | 'first_name' | 'last_name'>;

const initials = ({ username, first_name, last_name }: Person) => {
  const letters = `${first_name?.trim().charAt(0) ?? ''}${last_name?.trim().charAt(0) ?? ''}`;
  return (letters || username.slice(0, 2)).toUpperCase();
};

// The person's initials. Hidden from screen readers: the name or a label is always beside it.
const Avatar: React.FC<{ person: Person; className: string }> = ({ person, className }) => (
  <span className={className} aria-hidden="true">
    {initials(person)}
  </span>
);

export default Avatar;
