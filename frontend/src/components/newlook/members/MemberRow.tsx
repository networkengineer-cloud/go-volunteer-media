import React from 'react';
import { Link } from 'react-router-dom';
import type { GroupMember } from '../../../api/client';
import { formatDisplayName } from '../../../utils/formatName';
import Avatar from '../Avatar';
import { rolesOf } from './filters';

interface MemberRowProps {
  member: GroupMember;
  // Tells them apart from others with the same short name.
  name: string;
  isMe: boolean;
  isDesktop: boolean;
  // Undefined for who may not change tags.
  onTags?: () => void;
  // Whether to link to their account.
  canManage: boolean;
}

// A row on phones; on desktop its parts are columns.
const MemberRow: React.FC<MemberRowProps> = ({ member, name, isMe, isDesktop, onTags, canManage }) => {
  const profile = `/users/${member.user_id}/profile`;
  const contact = [member.email, member.phone_number].filter(Boolean);
  // The table has the username anyway.
  const shownName = `${isDesktop ? formatDisplayName(member) : name}${isMe ? ' (you)' : ''}`;

  const badges = rolesOf(member).map((role) => <span key={role} className="nl-members__role">{role}</span>);
  const tags = member.skill_tags.length > 0 && (
    <span className="nl-members__tags">
      {member.skill_tags.map(({ id, name: tag, color }) => (
        <span key={id} className="nl-members__tag"><span className="nl-members__dot" style={{ background: color }} />{tag}</span>
      ))}
    </span>
  );
  const tagsButton = onTags && (
    <button type="button" className="nl-text-button nl-members__button" aria-label={`Tags for ${name}`} onClick={onTags}>Tags</button>
  );

  const manageLink = canManage && (
    <Link to={`/users?person=${member.user_id}`} className="nl-text-button nl-members__button" aria-label={`Manage ${name}`}>Manage</Link>
  );

  if (!isDesktop) {
    return (
      <li className="nl-list__row">
        <Avatar person={member} className="nl-members__avatar" />
        <span className="nl-list__what nl-members__what">
          <span className="nl-members__who"><Link to={profile} className="nl-list__open">{shownName}</Link>{badges}</span>
          {tags}
          {contact.length > 0 && (
            <span className="nl-card__meta nl-members__contacts">{contact.map((line) => <span key={line}>{line}</span>)}</span>
          )}
        </span>
        {tagsButton}
        {manageLink}
      </li>
    );
  }
  return (
    <tr>
      <td>
        <span className="nl-members__person">
          <Avatar person={member} className="nl-members__avatar" />
          <span className="nl-list__what">
            <strong className="nl-members__name">{shownName}</strong>
            <span className="nl-card__meta">@{member.username}</span>
          </span>
        </span>
      </td>
      <td>{badges.length > 0 ? <span className="nl-members__who">{badges}</span> : 'Member'}</td>
      <td>{tags}</td>
      <td>{contact.length > 0 ? contact.map((line) => <span key={line} className="nl-members__contact">{line}</span>) : 'Not shared'}</td>
      <td>
        <span className="nl-members__actions">
          <Link to={profile} className="nl-text-button" aria-label={`Profile of ${name}`}>Profile</Link>
          {tagsButton}
          {manageLink}
        </span>
      </td>
    </tr>
  );
};

export default MemberRow;
