import React, { useLayoutEffect } from 'react';
import { Link, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { useShelterTimeZone } from '../../../../hooks/useShelterTimeZone';
import { formatDisplayName } from '../../../../utils/formatName';
import { todayInZone } from '../../../../utils/shelterTime';
import Avatar from '../../Avatar';
import { ForwardIcon } from '../../icons';
import { dayWritten } from '../../noteTime';
import type { Person } from './people';
import PersonPills from './PersonPills';

interface PeopleListProps {
  people: Person[];
  viewerId: number;
  isDesktop: boolean;
  chosenId: number | null;
  pathTo: (person: Person) => string;
}

// How far down the list someone was, by entry in the browser's history, so that
// Back from a person or their profile returns them there.
const places = new Map<string, number>();

const groupsOf = ({ groups }: Person) => groups.map(({ name }) => name).join(', ') || 'No groups';

const PeopleList: React.FC<PeopleListProps> = ({ people, viewerId, isDesktop, chosenId, pathTo }) => {
  const timeZone = useShelterTimeZone();
  const { key } = useLocation();
  const navigate = useNavigate();
  const navigationType = useNavigationType();

  useLayoutEffect(() => {
    const place = places.get(key);
    if (navigationType === 'POP' && place !== undefined) window.scrollTo(0, place);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- only when Back brings the list back
  // Runs on leaving, while the list is still on the page.
  useLayoutEffect(() => () => {
    places.set(key, window.scrollY);
  }, [key]);

  const nameOf = (person: Person) => `${formatDisplayName(person)}${person.id === viewerId ? ' (you)' : ''}`;
  const lastLogin = ({ loginIsKnown, last_login }: Person) => {
    if (!loginIsKnown) return 'Not shown';
    if (!last_login) return 'Never';
    return todayInZone(timeZone, new Date(last_login)) === todayInZone(timeZone) ? 'Today' : dayWritten(last_login, timeZone);
  };

  if (!isDesktop) {
    return (
      <ul className="nl-list__rows">
        {people.map((person) => (
          <li key={person.id} className="nl-list__row">
            <Avatar person={person} className="nl-accounts__avatar" />
            <span className="nl-list__what">
              <Link to={pathTo(person)} className="nl-list__open">{nameOf(person)}</Link>
              <span className="nl-card__meta">@{person.username} · {groupsOf(person)}</span>
            </span>
            <span className="nl-accounts__pills nl-accounts__pills--end"><PersonPills person={person} /></span>
            <span className="nl-list__chevron" aria-hidden="true"><ForwardIcon /></span>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="nl-list__rows">
      <table className="nl-accounts__table">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Groups</th>
            <th scope="col">Last login</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {people.map((person) => (
            // The whole row, for a mouse. The link in it is for everything else.
            <tr
              key={person.id}
              className={person.id === chosenId ? 'nl-accounts__chosen' : undefined}
              onClick={() => navigate(pathTo(person), { replace: true })}
            >
              <td>
                <span className="nl-accounts__person">
                  <Avatar person={person} className="nl-accounts__avatar" />
                  <span className="nl-list__what">
                    {/* Replaces the address, so that Back leaves the page. */}
                    <Link
                      to={pathTo(person)}
                      replace
                      className="nl-accounts__open"
                      aria-current={person.id === chosenId || undefined}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {nameOf(person)}
                    </Link>
                    <span className="nl-card__meta">@{person.username}</span>
                  </span>
                </span>
              </td>
              <td>{groupsOf(person)}</td>
              <td>{lastLogin(person)}</td>
              <td><span className="nl-accounts__pills"><PersonPills person={person} /></span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

export default PeopleList;
