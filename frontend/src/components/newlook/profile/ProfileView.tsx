import React from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { Group, UserProfile } from '../../../api/client';
import { useAuth } from '../../../hooks/useAuth';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { formatDisplayName } from '../../../utils/formatName';
import AnimalPhoto from '../AnimalPhoto';
import Avatar from '../Avatar';
import { ForwardIcon } from '../icons';
import NoteCard from '../NoteCard';
import Notice from '../Notice';
import { dayWritten } from '../noteTime';
import { useIsDesktop } from '../useIsDesktop';

const FIRST_ANIMALS = { phone: 4, desktop: 7 }; // a row at most widths

const Contact: React.FC<{ label: string; scheme: string; value?: string; without: string }> = ({ label, scheme, value, without }) => (
  <div className="nl-profile__contact">
    <dt>{label}</dt>
    <dd>{value ? <a href={`${scheme}:${value}`}>{value}</a> : without}</dd>
  </div>
);

const Tile: React.FC<{ value: string | number; label: string }> = ({ value, label }) => (
  <div className="nl-profile__tile">
    <dt>{label}</dt>
    <dd>{value}</dd>
  </div>
);

const ProfileView: React.FC<{ profile: UserProfile }> = ({ profile }) => {
  const { user } = useAuth();
  const timeZone = useShelterTimeZone();
  const isDesktop = useIsDesktop();
  const [searchParams, setSearchParams] = useSearchParams();
  // In the address, so that Back from an animal still has them all.
  const showAll = searchParams.get('animals') === 'all';

  // Only the person and site admins get the statistics and what goes with them.
  const { statistics } = profile;
  // Group admins get someone's tags, and with those all contact details.
  const seesContact = profile.skill_tags !== undefined;
  const isMe = profile.id === user?.id;
  const name = formatDisplayName(profile);
  const shortName = profile.first_name?.trim() || name;

  // The API gives groups and tags in any order.
  const mostActive = statistics?.most_active_group;
  const groups = [...(profile.groups ?? [])].sort(
    (a, b) => Number(b.id === mostActive?.group_id) - Number(a.id === mostActive?.group_id) || a.name.localeCompare(b.name),
  );
  // The person can be in groups that whoever looks at them isn't, and have left
  // some. Their own groups are fresher here than those from the login.
  const viewersGroups = (isMe ? profile.groups : user?.groups) ?? [];
  const canOpen = (groupId: number) => Boolean(user?.is_admin) || viewersGroups.some(({ id }) => id === groupId);

  const tags = [...(profile.skill_tags ?? [])].sort((a, b) => a.group_name.localeCompare(b.group_name) || a.name.localeCompare(b.name));
  const tagGroups = [...new Map(tags.map((tag) => [tag.group_id, tag.group_name]))];

  const animals = profile.animals_interacted_with ?? [];
  const firstAnimals = FIRST_ANIMALS[isDesktop ? 'desktop' : 'phone'];
  const notes = profile.recent_comments ?? [];
  const author = { ...profile, first_name: profile.first_name ?? '', last_name: profile.last_name ?? '' };
  const photoOf = (id: number) => animals.find(({ animal_id }) => animal_id === id)?.image_url;
  const announcements = profile.recent_announcements ?? [];

  const aboutGroup = (group: Group) =>
    group.id === mostActive?.group_id ? `Most notes here: ${mostActive.comment_count.toLocaleString('en-US')}` : group.description;

  const who = (
    <section className="nl-card nl-profile__card">
      <div className="nl-profile__who">
        <Avatar person={profile} className="nl-profile__avatar" />
        <div className="nl-profile__names">
          <h1 className="nl-profile__name">{name}{isMe && ' (you)'}</h1>
          <span className="nl-profile__username">@{profile.username}</span>
          {profile.created_at && (
            <span className="nl-card__meta">
              Member since {new Date(profile.created_at).toLocaleDateString('en-US', { timeZone, month: 'short', year: 'numeric' })}
            </span>
          )}
          {profile.is_admin && <span className="nl-pill nl-pill--info">Site admin</span>}
        </div>
      </div>
      <dl className="nl-profile__contacts">
        <Contact label="Email" scheme="mailto" value={profile.email} without={seesContact ? 'None' : 'Not shared'} />
        <Contact label="Phone" scheme="tel" value={profile.phone_number} without={seesContact ? 'None' : 'Not shared'} />
      </dl>
    </section>
  );

  const activity = statistics ? (
    <section className="nl-card nl-profile__card">
      <h2 className="nl-card__label">Activity</h2>
      <dl className={`nl-profile__tiles ${profile.is_admin ? 'nl-profile__tiles--admin' : ''}`}>
        <Tile value={statistics.total_comments.toLocaleString('en-US')} label="Notes" />
        <Tile value={statistics.animals_interacted.toLocaleString('en-US')} label="Animals" />
        {profile.is_admin && <Tile value={statistics.total_announcements.toLocaleString('en-US')} label="Announcements" />}
        {statistics.last_active_date && <Tile value={dayWritten(statistics.last_active_date, timeZone)} label="Last active" />}
      </dl>
    </section>
  ) : (
    <Notice tone="info">
      <p>You see part of this profile. Only {shortName} and site admins see the notes and animals on it.</p>
    </Notice>
  );

  const belongsTo = (
    <>
      {groups.length > 0 && (
        <section className="nl-profile__section">
          <h2 className="nl-card__label">Groups</h2>
          <ul className="nl-profile__groups">
            {groups.map((group) => {
              const content = (
                <>
                  {group.image_url
                    ? <img className="nl-profile__group-photo" src={group.image_url} alt="" />
                    : <span className="nl-profile__group-photo" aria-hidden="true">{group.name.charAt(0)}</span>}
                  <span className="nl-profile__group-text">
                    <strong>{group.name}</strong>
                    {aboutGroup(group) && <span className="nl-card__meta">{aboutGroup(group)}</span>}
                  </span>
                </>
              );
              return (
                <li key={group.id}>
                  {canOpen(group.id)
                    ? <Link to={`/groups/${group.id}`} className="nl-profile__group">{content}<ForwardIcon /></Link>
                    : <div className="nl-profile__group">{content}</div>}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {tags.length > 0 && (
        <section className="nl-card nl-profile__card">
          <h2 className="nl-card__label">Member tags</h2>
          {tagGroups.map(([groupId, groupName]) => (
            <div key={groupId} className="nl-profile__tag-group">
              {tagGroups.length > 1 && <h3 className="nl-card__meta">{groupName}</h3>}
              <ul className="nl-profile__tags">
                {tags.filter((tag) => tag.group_id === groupId).map((tag) => (
                  <li key={tag.id}><span className="nl-profile__dot" style={{ background: tag.color }} />{tag.name}</li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}
    </>
  );

  const work = (
    <>
      {animals.length > 0 && (
        <section className="nl-card nl-profile__card">
          <div className="nl-profile__heading">
            <h2 className="nl-card__label">{isMe ? "Animals you've worked with" : `Animals ${shortName} has worked with`}</h2>
            <span className="nl-card__meta">{animals.length}</span>
          </div>
          <ul className="nl-profile__animals">
            {(showAll ? animals : animals.slice(0, firstAnimals)).map((animal) => {
              const content = (
                <>
                  <AnimalPhoto animal={{ name: animal.animal_name, image_url: animal.image_url }} />
                  {animal.animal_name}
                </>
              );
              return (
                <li key={animal.animal_id}>
                  {canOpen(animal.group_id)
                    ? <Link to={`/groups/${animal.group_id}/animals/${animal.animal_id}/view`} className="nl-profile__animal">{content}</Link>
                    : <span className="nl-profile__animal">{content}</span>}
                </li>
              );
            })}
          </ul>
          {animals.length > firstAnimals && (
            <button
              type="button"
              className="nl-text-button nl-profile__all"
              aria-expanded={showAll}
              onClick={() => setSearchParams(showAll ? {} : { animals: 'all' }, { replace: true })}
            >
              {showAll ? 'Show fewer' : `See all ${animals.length}`}
            </button>
          )}
        </section>
      )}
      {notes.length > 0 && (
        <section className="nl-profile__section">
          <h2 className="nl-card__label">Recent notes</h2>
          {notes.map((note) => (
            <NoteCard
              key={note.id}
              note={{ ...note, user: author }}
              animal={{
                name: note.animal_name,
                image_url: photoOf(note.animal_id),
                href: canOpen(note.group_id) ? `/groups/${note.group_id}/animals/${note.animal_id}/view?comment=${note.id}` : undefined,
              }}
              isOwn={isMe}
            />
          ))}
        </section>
      )}
      {announcements.length > 0 && (
        <section className="nl-profile__section">
          <h2 className="nl-card__label">Recent announcements</h2>
          {announcements.map((announcement) => (
            <article key={announcement.id} className="nl-card">
              <h3 className="nl-card__title">{announcement.title || 'Announcement'}</h3>
              <span className="nl-card__meta">{dayWritten(announcement.created_at, timeZone)} · To everyone</span>
              <p className="nl-profile__announcement">{announcement.content}</p>
            </article>
          ))}
        </section>
      )}
    </>
  );

  // Without the work there is nothing for a second column.
  if (!isDesktop || !statistics) return <>{who}{activity}{belongsTo}{work}</>;
  return (
    <div className="nl-profile__columns">
      <div>{who}{belongsTo}</div>
      <div>{activity}{work}</div>
    </div>
  );
};

export default ProfileView;
