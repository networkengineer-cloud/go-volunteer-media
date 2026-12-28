import { useRef, useState } from 'react';
import axios from 'axios';
import { useToast } from '../../../hooks/useToast';
import { logFailure } from '../logFailure';
import { whyNot } from '../photos/uploads';
import { useIsOpen } from '../useIsOpen';

interface Words {
  // "Lee W. is now an admin", or what tells it from the answer. Without it the
  // page itself has to show it.
  done?: string | (() => string);
  // "Lee W. isn't an admin yet."
  failed: string;
}

// Sends one change to an account or a group, and keeps what to say when it fails.
export function useChange(onChanged: () => void) {
  const toast = useToast();
  const isOpen = useIsOpen();
  const isBusy = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ title: string; reason: string } | null>(null);

  // Whether it worked and is still on the page. Someone who went elsewhere
  // meanwhile only gets the message.
  const run = async (change: () => Promise<unknown>, { done, failed }: Words): Promise<boolean> => {
    if (isBusy.current) return false;
    isBusy.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await change();
      if (done) toast.showSuccess(typeof done === 'string' ? done : done());
      return isOpen.current;
    } catch (error) {
      logFailure('Failed to save a change:', error);
      const isUnknown = axios.isAxiosError(error) && !error.response;
      const title = isUnknown ? 'This may not be saved.' : failed;
      const reason = isUnknown ? 'The connection dropped before we heard back. Check it here before you try again.' : whyNot(error);
      if (isOpen.current) setFailure({ title, reason });
      else toast.showError(`${title} ${reason}`);
      return false;
    } finally {
      // Also after a failure, as part of it or all of it can be done.
      onChanged();
      isBusy.current = false;
      if (isOpen.current) setBusy(false);
    }
  };

  return { run, busy, failure, clear: () => setFailure(null) };
}
