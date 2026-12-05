import type { ReactNode } from 'react';
import type { Role } from '../api/types';
import { useUser } from '../auth/UserContext';
import { EmptyState } from './States';

export function RequireRole({ roles, children }: { roles: Role[]; children: ReactNode }) {
  const { user } = useUser();
  if (!roles.includes(user.role)) {
    return (
      <EmptyState title="Not available for your account">
        <p>
          This page is for {roles.map((r) => r.toLowerCase()).join(' or ')} accounts. Switch the demo
          account at the top of the page to see it.
        </p>
      </EmptyState>
    );
  }
  return <>{children}</>;
}
