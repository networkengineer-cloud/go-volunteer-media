import React, { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { adminDashboardApi, apiTokensApi } from '../../../api/client';
import type { AnimalAlert } from '../../../api/client';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import AnimalPhoto from '../AnimalPhoto';
import { ForwardIcon } from '../icons';
import Notice from '../Notice';
import { dayWritten } from '../noteTime';
import { useLoad } from '../useLoad';
import '../controls.css';
import './Admin.css';

const FIRST_ALERTS = 4;

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

const Tile: React.FC<{ value: number | undefined; label: string }> = ({ value, label }) => (
  <div className="nl-card nl-admin__tile">
    <dt>{label}</dt>
    <dd>{value === undefined ? '–' : value.toLocaleString('en-US')}</dd>
  </div>
);

interface PageLink {
  to: string;
  title: string;
  about?: string;
}

const Pages: React.FC<{ title: string; pages: PageLink[] }> = ({ title, pages }) => (
  <nav className="nl-admin__section" aria-label={title}>
    <h2 className="nl-card__label">{title}</h2>
    <ul className="nl-admin__rows">
      {pages.map(({ to, title: name, about }) => (
        <li key={to}>
          <Link to={to} className="nl-admin__row">
            <span className="nl-admin__what">
              <strong>{name}</strong>
              {about && <span className="nl-card__meta">{about}</span>}
            </span>
            <ForwardIcon />
          </Link>
        </li>
      ))}
    </ul>
  </nav>
);

// The API gives them as one text, "behavior,medical".
const tagsOf = ({ alert_tags }: AnimalAlert) =>
  (alert_tags ?? []).flatMap((tags) => tags.split(',')).filter(Boolean).map((tag) => `${tag.charAt(0).toUpperCase()}${tag.slice(1)}`);

const NeedsALook: React.FC<{ animals: AnimalAlert[] }> = ({ animals }) => {
  const timeZone = useShelterTimeZone();
  const [showAll, setShowAll] = useState(false);
  if (animals.length === 0) return null;
  return (
    <section className="nl-admin__section">
      <h2 className="nl-card__label">Needs a look</h2>
      <ul className="nl-admin__rows">
        {(showAll ? animals : animals.slice(0, FIRST_ALERTS)).map((animal) => (
          <li key={animal.animal_id}>
            <Link to={`/groups/${animal.group_id}/animals/${animal.animal_id}/view`} className="nl-admin__row">
              <AnimalPhoto animal={{ name: animal.animal_name, image_url: animal.image_url }} />
              <span className="nl-admin__what">
                <strong>{animal.animal_name}</strong>
                <span className="nl-card__meta">
                  {animal.group_name}{animal.last_comment && ` · note on ${dayWritten(animal.last_comment, timeZone)}`}
                </span>
              </span>
              <span className="nl-admin__pills">
                {tagsOf(animal).map((tag) => <span key={tag} className="nl-pill nl-pill--poor">{tag}</span>)}
              </span>
              <ForwardIcon />
            </Link>
          </li>
        ))}
      </ul>
      {animals.length > FIRST_ALERTS && (
        <button type="button" className="nl-text-button nl-admin__more" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
          {showAll ? 'Show fewer' : `Show all ${animals.length}`}
        </button>
      )}
    </section>
  );
};

// Where a site admin starts: a few counts, what needs a look, and every admin page.
const AdminHome: React.FC = () => {
  const [version, setVersion] = useState(0);
  const { data: stats, failed } = useLoad(useCallback(async () => (await adminDashboardApi.getStats()).data, []), version);
  // Without them the row just says less.
  const { data: tokens } = useLoad(useCallback(async () => (await apiTokensApi.list()).data ?? [], []), version);
  const activeTokens = tokens?.filter(({ expires_at }) => new Date(expires_at) > new Date()).length;

  const links = (
    <>
      <Pages
        title="People and groups"
        pages={[
          { to: '/users', title: 'Users', about: stats ? count(stats.total_users, 'person', 'people') : undefined },
          { to: '/admin/groups', title: 'Groups', about: stats ? count(stats.total_groups, 'group') : undefined },
        ]}
      />
      <Pages
        title="Animals"
        pages={[
          { to: '/admin/animals', title: 'Edit animals', about: 'Change status or group for many at once' },
          { to: '/admin/animal-tags', title: 'Tags', about: 'Animal, note and member tags' },
        ]}
      />
      <Pages
        title="Site"
        pages={[
          { to: '/admin/site-settings', title: 'Site settings', about: 'Name, time zone and home page picture' },
          { to: '/admin/site-settings?tab=announcements', title: 'Site announcements', about: 'Send to every group' },
          { to: '/admin/api-tokens', title: 'API tokens', about: activeTokens === undefined ? undefined : `${activeTokens} of yours active` },
        ]}
      />
    </>
  );

  return (
    <div className="nl-page nl-admin">
      <h1 className="nl-admin__heading">Admin</h1>
      {failed ? (
        <Notice tone="okay" role="alert">
          <p>Couldn't load the numbers. The pages below still work.</p>
          <button type="button" className="nl-button" onClick={() => setVersion(version + 1)}>Try again</button>
        </Notice>
      ) : (
        <dl className="nl-admin__tiles" aria-busy={!stats}>
          <Tile value={stats?.total_users} label="People" />
          <Tile value={stats?.total_groups} label="Groups" />
          <Tile value={stats?.total_animals} label="Animals" />
          <Tile value={stats?.system_health.comments_last_24h} label="Notes in 24 hours" />
        </dl>
      )}
      {/* A second column on desktop when there is something for it. */}
      <div className={stats && stats.animals_needing_attention?.length > 0 ? 'nl-admin__columns' : 'nl-admin__pages'}>
        {stats && <NeedsALook animals={stats.animals_needing_attention ?? []} />}
        <div className="nl-admin__links">{links}</div>
      </div>
    </div>
  );
};

export default AdminHome;
