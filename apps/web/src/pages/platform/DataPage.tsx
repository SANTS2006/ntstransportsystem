import { useQuery } from '@tanstack/react-query';
import { platformCan } from '@nts/shared';
import { useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { Alert, ErrorAlert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card, StatusBadge } from '../../components/ui/Card';
import { PageLoader } from '../../components/ui/Spinner';
import { gateHeaders } from '../../lib/gate';
import { api } from '../../lib/api';

interface Company {
  id: string;
  name: string;
  slug: string;
  status: string;
  totalRecords: number;
  byTable: Record<string, number>;
}

/** Platform-wide view of how much data each company holds, and a read-only export per company. */
export function DataPage() {
  const { user } = useAuth();
  const canExport = platformCan(user?.platformRoles ?? [], 'data.export');
  const q = useQuery({
    queryKey: ['platform', 'data'],
    queryFn: ({ signal }) => api<{ companies: Company[] }>('/platform/data/overview', { signal }),
  });
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');

  async function download(c: Company) {
    setBusy(c.id);
    setError('');
    try {
      const res = await fetch(`/api/v1/platform/data/tenants/${c.id}/export`, {
        credentials: 'same-origin',
        headers: gateHeaders(),
      });
      if (!res.ok) throw new Error('The export could not be made.');
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `company-${c.slug}-export.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The export could not be made.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="w-full space-y-5">
      <div>
        <h1 className="text-2xl font-semibold">Data management</h1>
        <p className="text-sm text-slate-700 dark:text-slate-300">
          How many records each company holds. Exports are read-only copies with passwords and
          tokens removed, and every export is written to the audit log. For a full backup or restore
          use the Backup page.
        </p>
      </div>
      {q.isPending && <PageLoader label="Counting records" />}
      {q.error && <ErrorAlert error={q.error} onRetry={() => void q.refetch()} />}
      {error && <Alert tone="error">{error}</Alert>}
      <ul className="space-y-2">
        {q.data?.companies.map((c) => (
          <li key={c.id}>
            <Card>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-semibold">{c.name}</p>
                  <p className="text-xs text-slate-500">/{c.slug}</p>
                </div>
                <div className="flex items-center gap-3 text-sm">
                  <StatusBadge status={c.status} />
                  <span className="tabular">{c.totalRecords.toLocaleString()} records</span>
                  <Button variant="secondary" onClick={() => setOpen(open === c.id ? null : c.id)}>
                    {open === c.id ? 'Hide' : 'Details'}
                  </Button>
                  {canExport && (
                    <Button
                      variant="secondary"
                      loading={busy === c.id}
                      onClick={() => void download(c)}
                    >
                      Export
                    </Button>
                  )}
                </div>
              </div>
              {open === c.id && (
                <ul className="mt-3 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
                  {Object.entries(c.byTable)
                    .sort((a, b) => b[1] - a[1])
                    .map(([t, n]) => (
                      <li key={t} className="flex justify-between gap-2">
                        <span className="truncate text-slate-600 dark:text-slate-400">{t}</span>
                        <span className="tabular">{n.toLocaleString()}</span>
                      </li>
                    ))}
                </ul>
              )}
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}
