import React, { useCallback } from 'react';
import { Link } from 'react-router-dom';
import { animalsApi } from '../../../api/client';
import type { AnimalNumbers } from '../../../api/client';
import { numbersPath } from '../../../utils/groupView';
import { addDays } from '../../../utils/shelterTime';
import { ForwardIcon, NumbersIcon } from '../icons';
import { useLoad } from '../useLoad';
import { days } from './words';
import './Numbers.css';

function summary({ as_of, sessions, length_of_stay }: AnimalNumbers): string {
  const average = length_of_stay?.average_days ?? null;
  const rough = sessions.rough_week.length;
  // Not none_lately: that is also true for an animal that came back after a recent session.
  const twoWeeks = addDays(as_of, -13); // Today is one of the 14 days.
  const without = sessions.last_logged.filter(({ date }) => date === null || date < twoWeeks).length;
  const parts = [
    average !== null && `Average stay ${days(average)}`,
    rough > 0 && `${rough} had a rough week`,
    without > 0 && `${without} with no session logged in 2 weeks`,
  ].filter(Boolean);
  return parts.join(' · ') || 'Animals by status, and their sessions';
}

// The way to a group's numbers, at the top of its animals. It works without the
// summary, so a failure to load that isn't worth a message.
const NumbersRow: React.FC<{ groupId: number }> = ({ groupId }) => {
  const fetch = useCallback(async (signal: AbortSignal) => (await animalsApi.getNumbers(groupId, { signal })).data, [groupId]);
  const { data } = useLoad(fetch, 0);
  return (
    <Link to={numbersPath(groupId)} className="nl-numbers-row">
      <span className="nl-numbers-row__icon"><NumbersIcon /></span>
      <span className="nl-numbers-row__what">
        <strong className="nl-numbers-row__title">Numbers</strong>
        {data && <span className="nl-card__meta">{summary(data)}</span>}
      </span>
      <ForwardIcon />
    </Link>
  );
};

export default NumbersRow;
