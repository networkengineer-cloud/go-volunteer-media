import React, { useContext } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { ShellHeaderContext } from '../../contexts/ShellHeaderContext';
import './HeaderAction.css';

type HeaderActionProps = {
  label: string;
  icon: React.ReactNode;
  // Beside the icon in the phone's header, like "Add".
  shortLabel?: string;
  // For what is on the page itself on desktop.
  phoneOnly?: boolean;
} & (
  | { to: string; onClick?: never }
  | { onClick: () => void; to?: never }
);

// A page's own action. On phones it is an icon in the shell's header; on desktop
// a labelled button where the page renders this. CSS shows one or the other.
const HeaderAction: React.FC<HeaderActionProps> = ({ label, icon, shortLabel, phoneOnly = false, to, onClick }) => {
  const { actionSlot } = useContext(ShellHeaderContext);

  const control = (className: string, children: React.ReactNode, ariaLabel?: string) =>
    to !== undefined ? (
      <Link to={to} className={className} aria-label={ariaLabel}>
        {children}
      </Link>
    ) : (
      <button type="button" className={className} aria-label={ariaLabel} onClick={onClick}>
        {children}
      </button>
    );

  return (
    <>
      {actionSlot && createPortal(
        control(`nl-bar__action ${shortLabel ? 'nl-bar__action--labelled' : ''}`, <>{icon}{shortLabel}</>, label),
        actionSlot,
      )}
      {!phoneOnly && (
        <span className="nl-page-action">{control('nl-page-action__button', <>{icon}{label}</>)}</span>
      )}
    </>
  );
};

export default HeaderAction;
