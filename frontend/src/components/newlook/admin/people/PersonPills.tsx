import React from 'react';
import { isLocked, neverLoggedIn } from './people';
import type { Person } from './people';

// What stands out about someone's account.
const PersonPills: React.FC<{ person: Person }> = ({ person }) => {
  if (person.isDeleted) return <span className="nl-pill nl-pill--quiet">Deleted</span>;
  return (
    <>
      {isLocked(person) && <span className="nl-pill nl-pill--poor">Locked</span>}
      {person.is_admin
        ? <span className="nl-pill nl-pill--info">Admin</span>
        : person.adminOf.length > 0 && <span className="nl-pill nl-pill--info">Group admin</span>}
      {neverLoggedIn(person) && <span className="nl-pill nl-pill--okay">Never logged in</span>}
    </>
  );
};

export default PersonPills;
