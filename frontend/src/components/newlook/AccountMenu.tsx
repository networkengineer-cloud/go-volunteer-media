import React, { useEffect, useRef, useState } from 'react';
import type { Group, User } from '../../api/client';
import type { GroupView } from '../../utils/groupView';
import Avatar from './Avatar';
import { LinkRow, LogOutRow, SwitchGroupRow } from './MenuRows';

interface AccountMenuProps {
  user: User;
  groupId: number | undefined;
  groups: Group[];
  view: GroupView | undefined;
  active: boolean;
}

// "My settings" in the desktop bar: only what is the person's own. A group's
// pages are in the bar, and what its admins can do is on those pages.
const AccountMenu: React.FC<AccountMenuProps> = ({ user, groupId, groups, view, active }) => {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div
      ref={menuRef}
      className="nl-account"
      onBlur={(e) => {
        // Tabbed out of the menu. A click on empty space has no relatedTarget.
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className={`nl-bar__item ${active ? 'nl-bar__item--active' : ''}`}
        aria-expanded={open}
        aria-controls="nl-account-menu"
        onClick={() => setOpen(!open)}
      >
        <Avatar person={user} className="nl-account__avatar" />
        My settings
      </button>
      <div id="nl-account-menu" className="nl-account__menu nl-rows" hidden={!open}>
        <LinkRow to="/settings">Settings</LinkRow>
        <SwitchGroupRow groupId={groupId} groups={groups} view={view} />
        <LogOutRow />
      </div>
    </div>
  );
};

export default AccountMenu;
