import React, { useCallback, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../../../hooks/useAuth';
import SkeletonLoader from '../../../SkeletonLoader';
import Notice from '../../Notice';
import { useLoad } from '../../useLoad';
import { loadManagedGroups } from '../managedGroups';
import { useKeptFocus } from '../useKeptFocus';
import { canEdit, capitalized, CATEGORIES, KINDS, loadTags } from './tags';
import type { AnimalTagCategory, Tag, TagKind } from './tags';
import { DeleteTagSheet, TagSheet } from './TagSheets';
import '../../controls.css';
import '../../ListPage.css';
import '../Admin.css';
import './Tags.css';

type OpenSheet = { type: 'add'; category?: AnimalTagCategory } | { type: 'edit' | 'delete'; tag: Tag };

interface TagSectionProps {
  title: string;
  about?: string;
  kind: TagKind;
  tags: Tag[];
  onAdd: () => void;
  onOpen: (sheet: OpenSheet) => void;
}

const TagSection: React.FC<TagSectionProps> = ({ title, about, kind, tags, onAdd, onOpen }) => (
  <section className="nl-admin__section" aria-label={title}>
    <div className="nl-tags__heading">
      <h2 className="nl-card__label">{title}</h2>
      <button type="button" className="nl-text-button" aria-haspopup="dialog" aria-label={`Add to ${title}`} onClick={onAdd}>Add</button>
    </div>
    {about && <p className="nl-card__meta nl-tags__about">{about}</p>}
    {tags.length === 0 ? (
      <div className="nl-card nl-tags__none">No tags yet.</div>
    ) : (
      <ul className="nl-admin__rows">
        {tags.map((tag) => {
          const type = canEdit(kind) ? 'edit' : 'delete';
          return (
            <li key={tag.id} className="nl-tags__row">
              <span className="nl-tags__dot" style={{ background: tag.color }} />
              <span className="nl-tags__name">{capitalized(tag.name)}</span>
              {tag.is_system ? <span className="nl-card__meta">Built in</span> : (
                <button
                  type="button"
                  className={`nl-text-button ${type === 'delete' ? 'nl-text-button--danger' : ''}`}
                  aria-haspopup="dialog"
                  aria-label={`${capitalized(type)} ${tag.name}`}
                  onClick={() => onOpen({ type, tag })}
                >
                  {capitalized(type)}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    )}
  </section>
);

// The tags of a group's animals, notes and members, for its admins.
const TagsPage: React.FC = () => {
  const { isAdmin } = useAuth();
  const [searchParams] = useSearchParams();
  const [groupsVersion, setGroupsVersion] = useState(0);
  const { data: groups, failed: groupsFailed } = useLoad(useCallback(() => loadManagedGroups(isAdmin), [isAdmin]), groupsVersion);

  const asked = Number(searchParams.get('group'));
  const group = groups?.find(({ id }) => id === asked) ?? groups?.[0];
  const kind = (Object.keys(KINDS) as TagKind[]).find((one) => one === searchParams.get('tab')) ?? 'animal';

  if (groupsFailed) {
    return (
      <div className="nl-page nl-admin">
        <div className="nl-card nl-tags__message" role="alert">
          <p>Couldn't load your groups. Check your connection.</p>
          <button type="button" className="nl-button" onClick={() => setGroupsVersion((v) => v + 1)}>Try again</button>
        </div>
      </div>
    );
  }
  return (
    <div className="nl-page nl-admin nl-tags">
      <h1 className="nl-admin__heading">Tags</h1>
      {!groups ? <div aria-busy="true"><SkeletonLoader variant="comment" count={4} /></div>
        : !group ? (
          <div className="nl-card nl-tags__message">
            <p>{isAdmin ? 'There are no groups yet. Tags belong to a group.' : 'Only the admins of a group can change its tags.'}</p>
          </div>
        ) : <GroupTags key={group.id} group={group} groups={groups} kind={kind} />}
    </div>
  );
};

interface GroupTagsProps {
  group: { id: number; name: string };
  groups: { id: number; name: string }[];
  kind: TagKind;
}

const GroupTags: React.FC<GroupTagsProps> = ({ group, groups, kind }) => {
  const [, setSearchParams] = useSearchParams();
  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);
  const { data, failed, missed } = useLoad(useCallback(() => loadTags(group.id), [group.id]), version);
  const tabsRef = useKeptFocus<HTMLElement>(data);
  const [sheet, setSheet] = useState<OpenSheet | null>(null);

  const addressOf = (groupId: number, tab: TagKind) => ({ group: String(groupId), ...(tab !== 'animal' && { tab }) });
  const tags = data?.[kind] ?? [];
  const section = (title: string, shown: Tag[], about?: string, category?: AnimalTagCategory) => (
    <TagSection
      key={title}
      title={title}
      about={about}
      kind={kind}
      tags={shown}
      onAdd={() => setSheet({ type: 'add', category })}
      onOpen={setSheet}
    />
  );

  return (
    <>
      <div className="nl-field nl-tags__group">
        <label className="nl-field__label" htmlFor="tags-group">Group</label>
        <select
          id="tags-group"
          className="nl-field__input"
          value={group.id}
          onChange={(e) => setSearchParams(addressOf(Number(e.target.value), kind), { replace: true })}
        >
          {groups.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </div>
      <nav ref={tabsRef} tabIndex={-1} className="nl-tabs nl-tags__tabs" aria-label="Kinds of tags">
        {(Object.keys(KINDS) as TagKind[]).map((one) => (
          <Link
            key={one}
            to={`?${new URLSearchParams(addressOf(group.id, one))}`}
            replace // so that Back leaves the page
            className="nl-tabs__tab"
            aria-current={one === kind ? 'page' : undefined}
          >
            {KINDS[one].tab}
          </Link>
        ))}
      </nav>

      {missed && (
        <Notice tone="okay">
          <p>Couldn't refresh this page, so it may be out of date.</p>
          <button type="button" className="nl-button" onClick={reload}>Try again</button>
        </Notice>
      )}
      {failed ? (
        <div className="nl-card nl-tags__message" role="alert">
          <p>Couldn't load the tags. Check your connection.</p>
          <button type="button" className="nl-button" onClick={reload}>Try again</button>
        </div>
      ) : !data ? (
        <div aria-busy="true"><SkeletonLoader variant="comment" count={4} /></div>
      ) : kind === 'animal' ? (
        <div className="nl-tags__sections">
          {CATEGORIES.map(([category, label]) =>
            // One of neither kind, which the API doesn't allow, would otherwise be nowhere.
            section(label, tags.filter((tag) => (tag.category === 'walker_status') === (category === 'walker_status')), undefined, category))}
        </div>
      ) : kind === 'note' ? (
        section('Note tags', tags, 'Built in tags are added to a note by themselves, for its behavior and medical parts.')
      ) : (
        section('Member tags', tags, 'Say how experienced someone is or what they do. Give them to people on the Members page.')
      )}

      {sheet && (sheet.type === 'delete' ? (
        <DeleteTagSheet
          groupId={group.id}
          groupName={group.name}
          kind={kind}
          tag={sheet.tag}
          onChanged={reload}
          onClose={() => setSheet(null)}
        />
      ) : (
        <TagSheet
          groupId={group.id}
          kind={kind}
          tag={sheet.type === 'edit' ? sheet.tag : undefined}
          category={sheet.type === 'add' ? sheet.category : undefined}
          tags={tags}
          onChanged={reload}
          onDelete={() => sheet.type === 'edit' && setSheet({ type: 'delete', tag: sheet.tag })}
          onClose={() => setSheet(null)}
        />
      ))}
    </>
  );
};

export default TagsPage;
