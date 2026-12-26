import React, { createContext, useState } from 'react';
import type { ReactNode } from 'react';

interface ShellTitleContextType {
  // Null until a page names itself.
  title: string | null;
  setTitle: (title: string | null) => void;
}

const ShellTitleContext = createContext<ShellTitleContextType>({ title: null, setTitle: () => {} });

// Exported for the useShellTitle hook (hooks/useShellTitle.ts), like ToastContext.
export { ShellTitleContext };

// The new look's header sits above the routes, so a page whose title isn't in
// its address (a dog's name) hands it up through here.
export const ShellTitleProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [title, setTitle] = useState<string | null>(null);
  return <ShellTitleContext.Provider value={{ title, setTitle }}>{children}</ShellTitleContext.Provider>;
};
