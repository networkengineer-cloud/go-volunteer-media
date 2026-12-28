import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useShelterTimeZone } from '../../../../hooks/useShelterTimeZone';
import AnimalPhoto from '../../AnimalPhoto';
import { ForwardIcon } from '../../icons';
import { useListPlace } from '../useListPlace';
import { animalsOf, extrasOf, lastActive, membersOf } from './groups';
import type { GroupRow } from './groups';

interface GroupsListProps {
  groups: GroupRow[];
  isDesktop: boolean;
  chosenId: number | null;
  pathTo: (group: GroupRow) => string;
  // Whether another group may open now. It asks about unsaved changes if not.
  mayOpen: (group: GroupRow) => boolean;
}

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

const GroupsList: React.FC<GroupsListProps> = ({ groups, isDesktop, chosenId, pathTo, mayOpen }) => {
  const timeZone = useShelterTimeZone();
  const navigate = useNavigate();
  useListPlace();

  const factsOf = ({ stats }: GroupRow) => {
    if (!stats) return undefined;
    const active = lastActive(stats, timeZone);
    return [capital(membersOf(stats)), animalsOf(stats), active ? `active ${active}` : 'no notes yet'].join(' · ');
  };

  if (!isDesktop) {
    return (
      <ul className="nl-list__rows">
        {groups.map((group) => {
          const facts = factsOf(group);
          return (
            <li key={group.id} className="nl-list__row nl-groups__row">
              <AnimalPhoto animal={group} />
              <span className="nl-list__what">
                <Link to={pathTo(group)} className="nl-list__open">{group.name}</Link>
                {facts && <span className="nl-card__meta">{facts}</span>}
                <span className="nl-card__meta">{extrasOf(group)}</span>
              </span>
              <span className="nl-list__chevron" aria-hidden="true"><ForwardIcon /></span>
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <div className="nl-list__rows">
      <table className="nl-admin-list__table nl-groups__table">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Members</th>
            <th scope="col">Animals</th>
            <th scope="col">Last note</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((group) => {
            const { id, stats } = group;
            return (
              // The whole row, for a mouse. The link in it is for everything else.
              <tr
                key={id}
                className={id === chosenId ? 'nl-admin-list__chosen' : undefined}
                onClick={() => mayOpen(group) && navigate(pathTo(group), { replace: true })}
              >
                <td>
                  <span className="nl-admin-list__item">
                    <AnimalPhoto animal={group} />
                    <span className="nl-list__what">
                      {/* Replaces the address, so that Back leaves the page. */}
                      <Link
                        to={pathTo(group)}
                        replace
                        className="nl-admin-list__open"
                        aria-current={id === chosenId || undefined}
                        onClick={(e) => {
                          e.stopPropagation();
                          // In a new tab nothing gets lost.
                          if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !mayOpen(group)) e.preventDefault();
                        }}
                      >
                        {group.name}
                      </Link>
                      <span className="nl-card__meta">{extrasOf(group)}</span>
                    </span>
                  </span>
                </td>
                <td>{stats?.user_count ?? '–'}</td>
                <td>{stats?.animal_count ?? '–'}</td>
                <td>{stats ? capital(lastActive(stats, timeZone) ?? 'none') : '–'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export default GroupsList;
