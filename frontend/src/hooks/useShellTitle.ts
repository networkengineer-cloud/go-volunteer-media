import { useContext, useEffect } from 'react';
import { ShellHeaderContext } from '../contexts/ShellHeaderContext';

// Names the page in the new look's header for as long as the page is open.
export function useShellTitle(title: string | undefined) {
  const { setTitle } = useContext(ShellHeaderContext);
  useEffect(() => {
    setTitle(title ?? null);
    return () => setTitle(null);
  }, [title, setTitle]);
}
