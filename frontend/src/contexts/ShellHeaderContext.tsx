import React, { createContext, useState } from 'react';
import type { ReactNode } from 'react';

interface ShellHeaderContextType {
  // Null until a page names itself.
  title: string | null;
  setTitle: (title: string | null) => void;
  // Where in the phone header a page's own button goes. Null without the shell.
  actionSlot: HTMLElement | null;
  setActionSlot: (slot: HTMLElement | null) => void;
}

const ShellHeaderContext = createContext<ShellHeaderContextType>({
  title: null,
  setTitle: () => {},
  actionSlot: null,
  setActionSlot: () => {},
});

// Exported for useShellTitle, HeaderAction and the shell, like ToastContext.
export { ShellHeaderContext };

// The new look's header sits above the routes, so what a page adds to it goes
// through here: a title that isn't in the address (a dog's name) and a button.
export const ShellHeaderProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [title, setTitle] = useState<string | null>(null);
  const [actionSlot, setActionSlot] = useState<HTMLElement | null>(null);
  return (
    <ShellHeaderContext.Provider value={{ title, setTitle, actionSlot, setActionSlot }}>
      {children}
    </ShellHeaderContext.Provider>
  );
};
