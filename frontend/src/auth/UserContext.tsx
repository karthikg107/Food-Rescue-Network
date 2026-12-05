import { createContext, useContext, useState, type ReactNode } from 'react';
import type { User } from '../api/types';
import { getActingUser, setActingUser } from './demoUsers';

interface UserContextValue {
  user: User;
  switchUser: (id: string) => void;
}

const UserContext = createContext<UserContextValue | null>(null);

export function UserProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User>(getActingUser);

  const switchUser = (id: string) => {
    setActingUser(id);
    setUser(getActingUser());
  };

  return (
    <UserContext.Provider value={{ user, switchUser }}>
      {children}
    </UserContext.Provider>
  );
}

// Hook lives beside its provider; fast refresh for this file is not needed.
// oxlint-disable-next-line react/only-export-components
export function useUser(): UserContextValue {
  const ctx = useContext(UserContext);
  if (!ctx) throw new Error('useUser must be used inside <UserProvider>');
  return ctx;
}
