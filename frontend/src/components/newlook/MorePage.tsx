import React from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../hooks/useAuth';
import type { Group } from '../../api/client';
import { formatDisplayName } from '../../utils/formatName';
import { groupViewPath } from '../../utils/groupView';
import Avatar from './Avatar';
import { GroupAdminRows, LinkRow, LogOutRow, ManageTagsRow, SwitchGroupRow, ThemeRow } from './MenuRows';
import './MorePage.css';

interface MorePageProps {
  // Null when the person has no group, or it didn't load.
  group: Group | null;
  groups: Group[];
  // Whether to show what this group's admins get, as "Viewing as" has it.
  canManage?: boolean;
}

// The last tab of the bottom nav: everything the other three don't hold.
const MorePage: React.FC<MorePageProps> = ({ group, groups, canManage = false }) => {
  const { user, isAdmin, isGroupAdmin } = useAuth();
  if (!user) return null;

  return (
    <div className="nl-more">
      <h1 className="nl-more__heading">More</h1>

      <Link to="/settings" className="nl-more__me">
        <Avatar person={user} className="nl-more__avatar" />
        <span className="nl-more__who">
          <strong className="nl-more__name">{formatDisplayName(user)}</strong>
          <span className="nl-more__about">Name, contact info, privacy, password</span>
        </span>
        <span className="nl-more__chevron" aria-hidden="true">›</span>
      </Link>

      {/* Only members and site admins can load a group, and both may see these. */}
      {group && (
        <nav className="nl-rows" aria-label="Group pages">
          {group.has_protocols && <LinkRow to={groupViewPath(group.id, 'protocols')}>Scripts</LinkRow>}
          <LinkRow to={groupViewPath(group.id, 'members')}>Members</LinkRow>
          <LinkRow to={groupViewPath(group.id, 'documents')}>Documents</LinkRow>
        </nav>
      )}

      {(isAdmin || isGroupAdmin) && (
        <nav className="nl-rows" aria-label="Admin pages">
          {isAdmin ? (
            <>
              <LinkRow to="/admin/dashboard" badge="Admins only">Admin tools</LinkRow>
              {canManage && <ManageTagsRow />}
            </>
          ) : (
            <GroupAdminRows />
          )}
        </nav>
      )}

      <div className="nl-rows">
        <SwitchGroupRow groupId={group?.id} groups={groups} />
        <ThemeRow />
        <LogOutRow />
      </div>
    </div>
  );
};

export default MorePage;
