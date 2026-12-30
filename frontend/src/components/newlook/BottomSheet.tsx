import React, { useId } from 'react';
import { createPortal } from 'react-dom';
import { useDialog } from '../../hooks/useDialog';
import { CloseIcon } from './icons';
import { useIsDesktop } from './useIsDesktop';
import { useSheetDrag } from './useSheetDrag';
import './controls.css';
import './BottomSheet.css';

interface BottomSheetProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  className?: string;
  // Before the title, like Cancel. The title is then in the middle on phones.
  leading?: React.ReactNode;
  // Under the title, like the animal and the day.
  subtitle?: string;
  // Beside the title, like "Clear all".
  action?: React.ReactNode;
  // Stays in view below the content while that scrolls, like the Save button.
  footer?: React.ReactNode;
  children: React.ReactNode;
}

// The new look's dialog: a sheet from the bottom on phones, centered on desktop.
// It behaves like Modal, and on phones it can also be dragged down to close it.
const BottomSheet: React.FC<BottomSheetProps> = ({ isOpen, onClose, title, className = '', leading, subtitle, action, footer, children }) => {
  const sheetRef = useDialog(isOpen, onClose);
  const titleId = useId();
  const { grip, onClickCapture } = useSheetDrag(sheetRef, onClose, !useIsDesktop());

  if (!isOpen) return null;

  return createPortal(
    <div className="nl-scrim" onClickCapture={onClickCapture} onClick={onClose} role="presentation">
      <div
        ref={sheetRef}
        className={`nl-sheet ${className}`}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        {/* Drawn as the handle on phones and as an X on desktop. */}
        <button type="button" className="nl-sheet__close" aria-label="Close" onClick={onClose} {...grip}>
          <CloseIcon />
        </button>
        <div className={`nl-sheet__header ${leading ? 'nl-sheet__header--centered' : ''}`} {...grip}>
          {leading}
          <div>
            <h2 id={titleId} className="nl-sheet__title">
              {title}
            </h2>
            {subtitle && <span className="nl-sheet__subtitle">{subtitle}</span>}
          </div>
          {action}
        </div>
        <div className="nl-sheet__content">{children}</div>
        {footer && <div className="nl-sheet__footer">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
};

export default BottomSheet;
