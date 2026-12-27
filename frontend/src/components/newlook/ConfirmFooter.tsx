import React from 'react';

interface ConfirmFooterProps {
  question: string;
  confirmLabel: string;
  cancelLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

// Asks in the footer of a sheet, instead of in a second dialog on top of it.
const ConfirmFooter: React.FC<ConfirmFooterProps> = ({ question, confirmLabel, cancelLabel, busy, onConfirm, onCancel }) => (
  <div className="nl-confirm" role="alert">
    <p className="nl-confirm__question">{question}</p>
    <div className="nl-confirm__buttons">
      <button type="button" className="nl-button" onClick={onCancel}>{cancelLabel}</button>
      <button type="button" className="nl-button nl-button--danger" disabled={busy} onClick={onConfirm}>{confirmLabel}</button>
    </div>
  </div>
);

export default ConfirmFooter;
