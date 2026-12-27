import { useSyncExternalStore } from 'react';
import { newLookChosen, onNewLookChange } from '../utils/newLook';
import { useAuth } from './useAuth';

// Whether to show the signed-in person the new look. Unlike calling
// newLookChosen directly, this re-renders when the switch changes, so the shell
// and the page never disagree about which look is on.
export function useNewLook(): boolean {
  const { user } = useAuth();
  return useSyncExternalStore(onNewLookChange, () => newLookChosen(user));
}
