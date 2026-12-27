import React from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../hooks/useAuth';
import { useSwitchGroup } from '../../hooks/useSwitchGroup';
import { useTheme } from '../../hooks/useTheme';
import type { Group } from '../../api/client';
import type { ThemePreference } from '../../contexts/ThemeContext';
import type { GroupView } from '../../utils/groupView';
import './MenuRows.css';

// Rows shared by the More page (phones) and the My settings menu (desktop).

export const LinkRow: React.FC<{ to: string; badge?: string; children: React.ReactNode }> = ({ to, badge, children }) => (
  <Link to={to} className="nl-row">
    {children}
    {badge && <span className="nl-row__badge">{badge}</span>}
    <span className="nl-row__chevron" aria-hidden="true">›</span>
  </Link>
);

interface SwitchGroupRowProps {
  groupId: number | undefined;
  groups: Group[];
  // The tab to open in the other group.
  view?: GroupView;
}

export const SwitchGroupRow: React.FC<SwitchGroupRowProps> = ({ groupId, groups, view }) => {
  const switchGroup = useSwitchGroup();
  if (groups.length < 2) return null;
  return (
    <label className="nl-row">
      Switch group
      <select
        className="nl-row__select"
        value={groupId}
        onChange={(e) => switchGroup(Number(e.target.value), view)}
      >
        {groups.map((group) => (
          <option key={group.id} value={group.id}>
            {group.name}
          </option>
        ))}
      </select>
    </label>
  );
};

export const ThemeRow: React.FC = () => {
  const { preference, setPreference } = useTheme();
  return (
    <label className="nl-row">
      Theme
      <select className="nl-row__select" value={preference} onChange={(e) => setPreference(e.target.value as ThemePreference)}>
        <option value="system">Follow system</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </label>
  );
};

export const LogOutRow: React.FC = () => {
  const { logout } = useAuth();
  return (
    <button type="button" className="nl-row nl-row--danger" onClick={logout}>
      Log out
    </button>
  );
};

export const ManageTagsRow: React.FC = () => <LinkRow to="/admin/animal-tags">Manage tags</LinkRow>;

// Site admins have the admin dashboard, which links to every admin page. Group
// admins may only open these three, so they get them one by one.
export const GroupAdminRows: React.FC = () => (
  <>
    <LinkRow to="/admin/animals">Edit animals</LinkRow>
    <ManageTagsRow />
    <LinkRow to="/users">Team members</LinkRow>
  </>
);
