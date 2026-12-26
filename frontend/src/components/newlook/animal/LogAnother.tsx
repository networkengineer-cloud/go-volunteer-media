import React, { useEffect, useState } from 'react';
import { animalsApi } from '../../../api/client';
import type { Animal } from '../../../api/client';
import AnimalPhoto from '../AnimalPhoto';
import { lastSessionDay } from '../notes/lastSessionDay';

interface LogAnotherProps {
  groupId: number;
  // Those this person just logged a session for.
  loggedIds: number[];
  onPick: (animal: Animal) => void;
}

// After a session: every animal of the group by name, to log the next one.
const LogAnother: React.FC<LogAnotherProps> = ({ groupId, loggedIds, onPick }) => {
  const [animals, setAnimals] = useState<Animal[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [search, setSearch] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    animalsApi
      .getAll(groupId, 'all', '', { signal: controller.signal })
      .then(({ data }) =>
        setAnimals(data.filter((a) => a.status !== 'archived').sort((a, b) => a.name.localeCompare(b.name))))
      .catch((error) => {
        if (controller.signal.aborted) return;
        console.error('Failed to load animals:', error);
        setFailed(true);
      });
    return () => controller.abort();
  }, [groupId]);

  // The session is saved. Without the list, the animals page still has them.
  if (failed) return null;
  if (!animals) return <p className="nl-card__meta" role="status">Loading animals…</p>;

  const wanted = (search ?? '').trim().toLowerCase();
  const shown = animals.filter((a) => a.name.toLowerCase().includes(wanted));

  return (
    <>
      <div className="nl-another__header">
        <h2 className="nl-another__title">Log another animal?</h2>
        <span className="nl-card__meta">All animals, by name</span>
      </div>
      {search !== null && (
        <input
          type="search"
          className="nl-another__search"
          aria-label="Search animals"
          placeholder="Search animals"
          autoFocus
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      )}
      <ul className="nl-another__animals" aria-label="Animals">
        {shown.map((animal) => {
          const logged = loggedIds.includes(animal.id);
          return (
            <li key={animal.id}>
              <button
                type="button"
                className={`nl-another__animal ${logged ? 'nl-another__animal--logged' : ''}`}
                onClick={() => onPick(animal)}
              >
                <AnimalPhoto animal={animal} />
                <span className="nl-another__name">
                  {animal.name}
                  {logged && <small>Logged by you</small>}
                  {lastSessionDay(animal) && <small>In quarantine</small>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {shown.length === 0 && <p className="nl-card__meta" role="status">No animal with that name</p>}
      {search === null && (
        <button type="button" className="nl-text-button" onClick={() => setSearch('')}>Search animals</button>
      )}
    </>
  );
};

export default LogAnother;
