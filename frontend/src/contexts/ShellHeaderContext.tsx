import React, { createContext, useCallback, useState } from 'react';
import type { ReactNode } from 'react';

interface ShellHeaderContextType {
  // Null until a page names itself.
  title: string | null;
  setTitle: (title: string | null) => void;
  // Where in the phone header a page's own button goes. Null without the shell.
  actionSlot: HTMLElement | null;
  setActionSlot: (slot: HTMLElement | null) => void;
  // Raised by refreshGroups, when a page changed a group that the menus show.
  groupsVersion: number;
  refreshGroups: () => void;
}

const ShellHeaderContext = createContext<ShellHeaderContextType>({
  title: null,
  setTitle: () => {},
  actionSlot: null,
  setActionSlot: () => {},
  groupsVersion: 0,
  refreshGroups: () => {},
});

// Exported for useShellTitle, HeaderAction and the shell, like ToastContext.
export { ShellHeaderContext };

// The new look's header sits above the routes, so what a page adds to it goes
// through here: a title that isn't in the address (a dog's name) and a button.
export const ShellHeaderProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [title, setTitle] = useState<string | null>(null);
  const [actionSlot, setActionSlot] = useState<HTMLElement | null>(null);
  const [groupsVersion, setGroupsVersion] = useState(0);
  const refreshGroups = useCallback(() => setGroupsVersion((version) => version + 1), []);
  return (
    <ShellHeaderContext.Provider value={{ title, setTitle, actionSlot, setActionSlot, groupsVersion, refreshGroups }}>
      {children}
    </ShellHeaderContext.Provider>
  );
};
