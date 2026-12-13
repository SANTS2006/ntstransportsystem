import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import NotFoundPage from '../../pages/NotFoundPage';
import { api } from '../../lib/api';
import { hasGate } from '../../lib/gate';
import { PageLoader } from '../ui/Spinner';

/**
 * Everything of the platform area sits behind this. Without a secret address, or when the server
 * says it is expired or revoked, the person sees the ordinary "not found" page and nothing else.
 */
export function GateGuard({ children }: { children: ReactNode }) {
  const check = useQuery({
    queryKey: ['platform-gate'],
    enabled: hasGate,
    retry: false,
    refetchOnWindowFocus: true,
    staleTime: 30_000,
    // A 204 has no body, and a query may not resolve to undefined.
    queryFn: ({ signal }) => api('/platform-gate/check', { signal }).then(() => true),
  });
  if (!hasGate || check.isError) return <NotFoundPage />;
  if (check.isPending) return <PageLoader label="Loading" full />;
  return <>{children}</>;
}
