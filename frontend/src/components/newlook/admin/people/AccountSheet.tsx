import React from 'react';
import BottomSheet from '../../BottomSheet';
import Notice from '../../Notice';
import type { useChange } from './useChange';

interface AccountSheetProps {
  title: string;
  subtitle?: string;
  // On the button, and while it is busy.
  save: [string, string];
  danger?: boolean;
  change: ReturnType<typeof useChange>;
  onSave: () => void;
  onClose: () => void;
  children: React.ReactNode;
}

// Any one thing to change or confirm about someone's account.
const AccountSheet: React.FC<AccountSheetProps> = ({ title, subtitle, save, danger, change, onSave, onClose, children }) => {
  const { busy, failure } = change;
  const close = () => {
    if (!busy) onClose();
  };
  return (
    <BottomSheet
      isOpen
      onClose={close}
      title={title}
      subtitle={subtitle}
      action={<button type="button" className="nl-text-button" disabled={busy} onClick={close}>Cancel</button>}
      footer={
        <>
          {failure && <Notice tone="danger" title={failure.title} role="alert"><p>{failure.reason}</p></Notice>}
          <button
            type="submit"
            form="nl-account-sheet-form"
            className={`nl-button ${danger ? 'nl-button--danger' : 'nl-button--main'}`}
            aria-disabled={busy || undefined}
          >
            {busy ? save[1] : save[0]}
          </button>
        </>
      }
    >
      <form
        id="nl-account-sheet-form"
        className="nl-fields"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) onSave();
        }}
      >
        {children}
      </form>
    </BottomSheet>
  );
};

export default AccountSheet;
