import { useEffect, useRef } from 'react';

// What every dialog does while it is open: takes the focus and keeps it inside,
// closes on Escape, stops the page behind from scrolling, and gives the focus
// back at the end. Returns the ref for the dialog element, which needs
// tabIndex={-1}. An area in it that scrolls needs tabIndex={0}, or Tab skips it
// and the keyboard can't scroll it. So does a frame, which also has to pass on the
// keys pressed in it, like ProtocolDocxViewer.
export function useDialog(isOpen: boolean, onClose: () => void) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const onCloseRef = useRef(onClose);

  // Keep the ref updated with the latest onClose
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (isOpen) {
      // Store the currently focused element
      previousFocusRef.current = document.activeElement as HTMLElement;

      // Focus the dialog
      dialogRef.current?.focus();

      // Handle escape key
      const handleEscape = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          onCloseRef.current();
        }
      };

      document.addEventListener('keydown', handleEscape);

      // Prevent body scroll
      document.body.style.overflow = 'hidden';

      return () => {
        document.removeEventListener('keydown', handleEscape);
        document.body.style.overflow = '';

        // Restore focus to the element that opened the dialog
        previousFocusRef.current?.focus();
      };
    }
  }, [isOpen]);

  // Focus trap implementation - only handle Tab key to trap focus
  // Don't interfere with normal typing in input fields
  useEffect(() => {
    if (!isOpen) return;

    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleTabKey = (e: KeyboardEvent) => {
      // Only handle Tab key for focus trap
      if (e.key !== 'Tab') return;

      // Get focusable elements at the time of Tab press
      const focusableElements = dialog.querySelectorAll<HTMLElement>(
        'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'
      );

      if (focusableElements.length === 0) return;

      const firstElement = focusableElements[0];
      const lastElement = focusableElements[focusableElements.length - 1];

      if (e.shiftKey) {
        // Shift + Tab (backwards). The dialog itself has the focus at first.
        if (document.activeElement === firstElement || document.activeElement === dialog) {
          e.preventDefault();
          lastElement?.focus();
        }
      } else {
        // Tab (forwards)
        if (document.activeElement === lastElement) {
          e.preventDefault();
          firstElement?.focus();
        }
      }
    };

    document.addEventListener('keydown', handleTabKey);

    return () => {
      document.removeEventListener('keydown', handleTabKey);
    };
  }, [isOpen]);

  return dialogRef;
}
