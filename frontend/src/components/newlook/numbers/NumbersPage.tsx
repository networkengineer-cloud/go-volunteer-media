import React, { useCallback, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { animalsApi, groupsApi } from '../../../api/client';
import type { AnimalNumbers } from '../../../api/client';
import { groupViewPath } from '../../../utils/groupView';
import SkeletonLoader from '../../SkeletonLoader';
import { capitalize, quarantinePermission, statusLabel, weekdayDate } from '../animal/facts';
import { shortDate } from '../noteTime';
import { orNull } from '../orNull';
import { StatusPill } from '../Pills';
import { RATINGS } from '../ratings';
import { useGoBack } from '../useGoBack';
import { useLoad } from '../useLoad';
import { days, monthName } from './words';
import '../controls.css';
import './Numbers.css';

const STATUS_COLORS: Record<string, string> = {
  available: 'green', under_behavior_mod: 'amber', under_vet_care: 'blue', bite_quarantine: 'red', foster: 'violet',
};
const RATING_COLORS: Record<number, string> = { 5: 'forest', 4: 'green', 3: 'yellow', 2: 'orange', 1: 'red' };

const colored = (color: string, more?: React.CSSProperties) =>
  ({ ...more, '--color': `var(--nl-chart-${color})` }) as React.CSSProperties;

const Total: React.FC<{ value: React.ReactNode; children: React.ReactNode }> = ({ value, children }) => (
  <p className="nl-numbers__total"><strong>{value}</strong> {children}</p>
);

interface Part {
  label: string;
  color: string;
  count: number;
}

// One bar in parts, and below it what each stands for. That list has every
// number, so the bar is only for the eyes.
const Parts: React.FC<{ label: string; parts: Part[]; withShares?: boolean }> = ({ label, parts, withShares }) => {
  const total = parts.reduce((sum, { count }) => sum + count, 0);
  return (
    <div>
      <div className="nl-numbers__bar" aria-hidden="true">
        {parts.filter(({ count }) => count > 0).map(({ label, color, count }) => (
          <span key={label} style={colored(color, { flexGrow: count })} />
        ))}
      </div>
      <ul className="nl-numbers__parts" aria-label={label}>
        {parts.map(({ label, color, count }) => (
          <li key={label}>
            <span className="nl-numbers__dot" style={colored(color)} aria-hidden="true" />
            <span className="nl-numbers__label">{label}</span>{' '}
            {withShares && total > 0 && <><span className="nl-card__meta">{Math.round((count / total) * 100)}%</span>{' '}</>}
            <strong>{count}</strong>
          </li>
        ))}
      </ul>
    </div>
  );
};

const LengthOfStay: React.FC<{ stay: NonNullable<AnimalNumbers['length_of_stay']> }> = ({ stay: { average_days, longest } }) => (
  <section className="nl-card nl-numbers__card" aria-labelledby="numbers-stay">
    <h2 id="numbers-stay" className="nl-card__label">Length of stay</h2>
    {average_days === null ? <p>No arrival dates yet.</p> : (
      <>
        <Total value={days(average_days)}>on average</Total>
        <div>
          <h3 className="nl-numbers__heading">Longest stays</h3>
          <ul className="nl-numbers__stays" aria-label="Longest stays">
            {longest.map((animal) => (
              <li key={animal.id}>
                <span className="nl-numbers__name">{animal.name}</span>{' '}
                <span className="nl-numbers__track" aria-hidden="true">
                  <span style={{ width: `${(animal.days / Math.max(longest[0].days, 1)) * 100}%` }} />
                </span>
                <span className="nl-numbers__value">{days(animal.days)}</span>
              </li>
            ))}
          </ul>
        </div>
        <p className="nl-card__meta">Days since each animal's arrival date. Animals in foster count too.</p>
      </>
    )}
  </section>
);

const RightNow: React.FC<{ numbers: AnimalNumbers }> = ({ numbers: { animals, as_of } }) => (
  <section className="nl-card nl-numbers__card" aria-labelledby="numbers-now">
    <h2 id="numbers-now" className="nl-card__label">Right now</h2>
    <Total value={animals.total}>{animals.total === 1 ? 'animal' : 'animals'} in the group</Total>
    <Parts
      label="Animals by status"
      parts={animals.by_status.map(({ status, count }) => ({ label: statusLabel(status), color: STATUS_COLORS[status], count }))}
    />
    {animals.in_quarantine.map((animal) => (
      <p key={animal.id} className="nl-numbers__quarantine">
        <strong>
          {animal.name} · bite quarantine{animal.quarantine_end_date && ` until ${weekdayDate(animal.quarantine_end_date)}`}
        </strong>
        <span>{capitalize(quarantinePermission(animal.quarantine_approval_status))}</span>
      </p>
    ))}
    <p className="nl-numbers__arrived">{animals.arrived_this_month || 'None'} arrived in {monthName(as_of)}.</p>
  </section>
);

const Sessions: React.FC<{ numbers: AnimalNumbers }> = ({ numbers: { sessions, as_of } }) => {
  const thisYear = as_of.slice(0, 4);
  const most = Math.max(...sessions.by_week.map(({ count }) => count), 1);
  const unrated = sessions.this_month - sessions.by_rating.reduce((sum, { count }) => sum + count, 0);
  return (
    <section className="nl-card nl-numbers__card nl-numbers__sessions" aria-labelledby="numbers-sessions">
      <h2 id="numbers-sessions" className="nl-card__label">Sessions</h2>
      <Total value={sessions.this_month}>
        {sessions.this_month === 1 ? 'session' : 'sessions'} logged in {monthName(as_of)}
      </Total>
      <ol className="nl-numbers__weeks" aria-label="Sessions by week">
        {sessions.by_week.map(({ start, count }) => (
          <li key={start}>
            <span className="nl-numbers__week-count">{count}</span>{' '}
            <span className="nl-numbers__week-bar" style={{ '--share': count / most } as React.CSSProperties} aria-hidden="true" />
            <span className="nl-numbers__week">{shortDate(start, start.slice(0, 4))}</span>
          </li>
        ))}
      </ol>

      <div>
        <h3 className="nl-numbers__heading">How they went</h3>
        <Parts
          label="Sessions by rating"
          withShares
          parts={sessions.by_rating.map(({ rating, count }) => ({ label: RATINGS[rating].label, color: RATING_COLORS[rating], count }))}
        />
        {unrated > 0 && (
          <p className="nl-card__meta">{unrated === 1 ? '1 session without a rating is' : `${unrated} sessions without a rating are`} left out here.</p>
        )}
      </div>

      <div>
        <h3 className="nl-numbers__heading">Rough week</h3>
        <p className="nl-card__meta">2 or more sessions rated Fair or Poor in the last 7 days, out of all rated sessions of that animal.</p>
        {sessions.rough_week.length > 0 ? (
          <ul className="nl-numbers__rows nl-numbers__rows--rough" aria-label="Rough week">
            {sessions.rough_week.map((animal) => (
              <li key={animal.id}>
                <span className="nl-numbers__name">{animal.name}</span>{' '}
                {animal.status !== 'available' && <><StatusPill status={animal.status} />{' '}</>}
                <span className="nl-numbers__value">{animal.fair_or_poor} of {animal.rated} Fair or Poor</span>
              </li>
            ))}
          </ul>
        ) : <p className="nl-numbers__none">None in the last 7 days.</p>}
      </div>

      {sessions.last_logged.length > 0 && (
        <div>
          <h3 className="nl-numbers__heading">Last session logged</h3>
          <ul className="nl-numbers__rows nl-numbers__rows--last" aria-label="Last session logged">
            {sessions.last_logged.map(({ id, name, date, none_lately }) => (
              <li key={id}>
                <span className="nl-numbers__name">{name}</span>{' '}
                {none_lately && <><span className="nl-pill nl-pill--okay">No session logged</span>{' '}</>}
                <span className="nl-numbers__value">
                  {date === null ? 'None yet' : date === as_of ? 'Today' : shortDate(date, thisYear)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="nl-card__meta">Notes can go in a few days late, so this shows what's been logged.</p>
    </section>
  );
};

const Numbers: React.FC<{ groupId: number }> = ({ groupId }) => {
  const goBack = useGoBack();
  const [attempt, setAttempt] = useState(0);
  const fetch = useCallback(
    async (signal: AbortSignal) => {
      const [{ data: numbers }, group] = await Promise.all([
        animalsApi.getNumbers(groupId, { signal }),
        orNull(groupsApi.getById(groupId)),
      ]);
      return { numbers, group };
    },
    [groupId],
  );
  const { data, failed } = useLoad(fetch, attempt);
  const about = data && [data.group?.name, `as of ${weekdayDate(data.numbers.as_of)}`].filter(Boolean).join(' · ');

  return (
    <div className="nl-page nl-numbers" aria-busy={!data && !failed}>
      <div className="nl-numbers__top">
        <div>
          {/* On phones the header above has it. */}
          <h1 className="nl-numbers__title">Numbers</h1>
          {about && (
            <p className="nl-numbers__about">{about}<span className="nl-numbers__who">. Everyone in the group can see these.</span></p>
          )}
        </div>
        <button type="button" className="nl-text-button nl-numbers__back" onClick={() => goBack(groupViewPath(groupId, 'animals'))}>
          <span aria-hidden="true">‹&nbsp;</span>Animals
        </button>
      </div>

      {failed ? (
        <div className="nl-card nl-numbers__message" role="alert">
          <p>Couldn't load the numbers.</p>
          <button type="button" className="nl-button" onClick={() => setAttempt(attempt + 1)}>Try again</button>
        </div>
      ) : !data ? (
        <SkeletonLoader variant="comment" count={3} />
      ) : (
        <div className="nl-numbers__cards">
          <div className="nl-numbers__animals">
            {data.numbers.length_of_stay && <LengthOfStay stay={data.numbers.length_of_stay} />}
            <RightNow numbers={data.numbers} />
          </div>
          <Sessions numbers={data.numbers} />
          {!data.numbers.length_of_stay && (
            <p className="nl-card__meta nl-numbers__setting">
              To see how long animals have been here, turn on <Link to="/settings">Show days at the shelter</Link> in My settings.
            </p>
          )}
        </div>
      )}
    </div>
  );
};

// Another group starts afresh.
const NumbersPage: React.FC = () => {
  const { groupId } = useParams();
  return <Numbers key={groupId} groupId={Number(groupId)} />;
};

export default NumbersPage;
