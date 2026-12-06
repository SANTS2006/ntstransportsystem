import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Star } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../lib/api';
import { Alert, ErrorAlert } from '../ui/Alert';
import { Button } from '../ui/Button';
import { Badge, Card } from '../ui/Card';
import { PageLoader } from '../ui/Spinner';
import { useToast } from '../ui/Toast';

interface Item {
  id: string;
  rating: number;
  message: string;
  name: string | null;
  email: string | null;
  status: 'NEW' | 'HANDLED';
  createdAt: string;
  company: string | null;
}

const when = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(iso),
  );

export function Stars({ value }: { value: number }) {
  return (
    <span role="img" aria-label={`${value} out of 5`} className="inline-flex gap-0.5">
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          aria-hidden="true"
          className={`size-4 ${n <= value ? 'fill-amber-400 text-amber-400' : 'text-slate-300 dark:text-slate-600'}`}
        />
      ))}
    </span>
  );
}

/**
 * Feedback sent from the websites. The same list serves the platform administrators (everything,
 * with a filter for the platform website or the companies') and a company's administrators (their
 * own website's).
 */
export function FeedbackList({
  listPath,
  handledPath,
  filterScope = false,
  queryKey,
}: {
  /** e.g. /platform/feedback or /tenants/<id>/feedback */
  listPath: string;
  handledPath: (id: string) => string;
  filterScope?: boolean;
  queryKey: unknown[];
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const [status, setStatus] = useState<'NEW' | 'HANDLED'>('NEW');
  const [scope, setScope] = useState('');
  const q = useQuery({
    queryKey: [...queryKey, status, scope],
    queryFn: ({ signal }) =>
      api<{ feedback: Item[] }>(
        `${listPath}?limit=100&status=${status}${scope ? `&scope=${scope}` : ''}`,
        { signal },
      ),
  });
  const mark = useMutation({
    mutationFn: (v: { id: string; handled: boolean }) =>
      api(handledPath(v.id), { method: 'POST', body: { handled: v.handled } }),
    onSuccess: () => qc.invalidateQueries({ queryKey }),
    onError: (e) => toast(e instanceof Error ? e.message : 'Could not update', 'error'),
  });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Feedback" className="flex gap-2">
          {(['NEW', 'HANDLED'] as const).map((s) => (
            <button
              key={s}
              role="tab"
              type="button"
              aria-selected={status === s}
              onClick={() => setStatus(s)}
              className={`min-h-11 rounded-lg px-4 text-sm font-medium ${status === s ? 'bg-brand-600 text-white' : 'border border-slate-300 dark:border-slate-600'}`}
            >
              {s === 'NEW' ? 'New' : 'Handled'}
            </button>
          ))}
        </div>
        {filterScope && (
          <select
            aria-label="Source"
            value={scope}
            onChange={(e) => setScope(e.target.value)}
            className="min-h-11 rounded-lg border border-slate-300 bg-white px-2 text-sm dark:border-slate-600 dark:bg-slate-900"
          >
            <option value="">All websites</option>
            <option value="platform">Platform website</option>
            <option value="companies">Company websites</option>
          </select>
        )}
      </div>
      {q.isPending && <PageLoader label="Loading feedback" />}
      {q.error && <ErrorAlert error={q.error} onRetry={() => void q.refetch()} />}
      {q.data?.feedback.length === 0 && (
        <Alert tone="info">{status === 'NEW' ? 'No new feedback.' : 'Nothing handled yet.'}</Alert>
      )}
      <ul className="space-y-3">
        {q.data?.feedback.map((f) => (
          <li key={f.id}>
            <Card>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2">
                    <Stars value={f.rating} />
                    {filterScope && (
                      <Badge tone={f.company ? 'amber' : 'slate'} icon={null}>
                        {f.company ?? 'Platform website'}
                      </Badge>
                    )}
                  </p>
                  <p className="mt-2 whitespace-pre-wrap text-sm">{f.message}</p>
                  <p className="mt-2 text-xs text-slate-500">
                    {f.name ?? 'Anonymous'} · {when(f.createdAt)}
                    {f.email && (
                      <>
                        {' · '}
                        <a
                          className="text-brand-700 dark:text-brand-500"
                          href={`mailto:${f.email}`}
                        >
                          {f.email}
                        </a>
                      </>
                    )}
                  </p>
                </div>
                <Button
                  variant={f.status === 'NEW' ? 'primary' : 'secondary'}
                  loading={mark.isPending && mark.variables?.id === f.id}
                  onClick={() => mark.mutate({ id: f.id, handled: f.status === 'NEW' })}
                >
                  {f.status === 'NEW' ? 'Mark handled' : 'Reopen'}
                </Button>
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}
