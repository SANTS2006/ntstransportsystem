import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Withdrawals } from '../../components/finance/Withdrawals';
import { Alert, ErrorAlert } from '../../components/ui/Alert';
import { Badge, Card } from '../../components/ui/Card';
import { PageLoader } from '../../components/ui/Spinner';
import { api } from '../../lib/api';
import { money } from '../../lib/format';

const CUR = 'SLE';
const tone = { SUCCEEDED: 'green', PENDING: 'amber', FAILED: 'red' } as const;
const tabBtn = (on: boolean) =>
  `min-h-11 rounded-lg px-4 text-sm font-medium ${on ? 'bg-brand-600 text-white' : 'border border-slate-300 dark:border-slate-600'}`;

interface Pay {
  id: string;
  reference: string;
  company: string;
  plan: string;
  invoice: string;
  kind: string;
  interval: string;
  periodStart: string;
  periodEnd: string;
  amountMinor: number;
  currency: string;
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  providerSession: string | null;
  createdAt: string;
}

/** Subscription money: payments from every company, and withdrawing the platform's revenue. */
export function SubscriptionPaymentsPage() {
  const [tab, setTab] = useState<'payments' | 'withdrawals'>('payments');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);
  const list = useQuery({
    queryKey: ['platform', 'sub-payments', status, q, offset],
    enabled: tab === 'payments',
    queryFn: ({ signal }) =>
      api<{ total: number; payments: Pay[] }>(
        `/platform/subscription-payments?limit=25&offset=${offset}${status ? `&status=${status}` : ''}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`,
        { signal },
      ),
  });
  return (
    <div className="w-full space-y-5">
      <div>
        <h1 className="text-2xl font-semibold">Subscription payments</h1>
        <p className="text-sm text-slate-700 dark:text-slate-300">
          Money companies pay for their plans. A company's own business funds are never shown or
          withdrawn here.
        </p>
      </div>
      <div role="tablist" className="flex gap-2">
        <button
          role="tab"
          aria-selected={tab === 'payments'}
          className={tabBtn(tab === 'payments')}
          onClick={() => setTab('payments')}
        >
          Payments
        </button>
        <button
          role="tab"
          aria-selected={tab === 'withdrawals'}
          className={tabBtn(tab === 'withdrawals')}
          onClick={() => setTab('withdrawals')}
        >
          Revenue withdrawals
        </button>
      </div>
      {tab === 'withdrawals' && (
        <Withdrawals
          base="/platform/finance"
          queryKey={['platform', 'finance']}
          receivedLabel="Subscription revenue"
        />
      )}
      {tab === 'payments' && (
        <>
          <div className="flex flex-wrap gap-3">
            <input
              aria-label="Search company or reference"
              placeholder="Search company or reference"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setOffset(0);
              }}
              className="min-h-11 min-w-56 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm dark:border-slate-600 dark:bg-slate-900"
            />
            <select
              aria-label="Status"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setOffset(0);
              }}
              className="min-h-11 rounded-lg border border-slate-300 bg-white px-2 text-sm dark:border-slate-600 dark:bg-slate-900"
            >
              <option value="">Any status</option>
              <option value="SUCCEEDED">Succeeded</option>
              <option value="PENDING">Pending</option>
              <option value="FAILED">Failed</option>
            </select>
          </div>
          {list.isPending && <PageLoader label="Loading payments" />}
          {list.error && <ErrorAlert error={list.error} onRetry={() => void list.refetch()} />}
          {list.data?.payments.length === 0 && <Alert tone="info">No payments found.</Alert>}
          <ul className="space-y-2">
            {list.data?.payments.map((p) => (
              <li key={p.id}>
                <Card>
                  <div className="flex flex-wrap items-start justify-between gap-3 text-sm">
                    <div className="min-w-0">
                      <p className="font-semibold">{p.company}</p>
                      <p className="text-xs text-slate-500">
                        {p.plan} · {p.interval.toLowerCase()} ·{' '}
                        {new Date(p.periodStart).toLocaleDateString()} to{' '}
                        {new Date(p.periodEnd).toLocaleDateString()}
                      </p>
                      <p className="break-all text-xs text-slate-500">
                        {p.invoice} · {p.reference}
                        {p.providerSession ? ` · Monime ${p.providerSession}` : ''}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="font-semibold tabular">{money(p.amountMinor, p.currency)}</p>
                      <Badge tone={tone[p.status]} icon={null}>
                        {p.status.toLowerCase()}
                      </Badge>
                      <p className="text-xs text-slate-500">
                        {new Date(p.createdAt).toLocaleString()}
                      </p>
                    </div>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
          {list.data && (
            <div className="flex items-center justify-between text-sm">
              <span>{list.data.total} payments</span>
              <span className="flex gap-2">
                <button
                  className={tabBtn(false)}
                  disabled={offset === 0}
                  onClick={() => setOffset((o) => Math.max(0, o - 25))}
                >
                  Previous
                </button>
                <button
                  className={tabBtn(false)}
                  disabled={offset + 25 >= list.data.total}
                  onClick={() => setOffset((o) => o + 25)}
                >
                  Next
                </button>
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
}

interface Analytics {
  companies: Record<string, number>;
  subscriptions: {
    trialing: number;
    active: number;
    pastDue: number;
    expired: number;
    suspended: number;
    cancelled: number;
    trialConversionPercent: number;
  };
  totals: { users: number; terminals: number; vehicles: number };
  revenue: {
    mrrMinor: number;
    arrMinor: number;
    inRangeMinor: number;
    series: { day: string; amountMinor: number }[];
  };
  payments: { succeeded: number; failed: number; pending: number };
  byPlan: {
    planId: string;
    name: string;
    subscribers: number;
    active: number;
    trialing: number;
    mrrMinor: number;
  }[];
  withdrawals: { platformCompletedMinor: number; platformPendingMinor: number };
  upcomingRenewals: { tenantId: string; company: string; on: string }[];
  overdue: { tenantId: string; company: string; status: string }[];
  tenantBusiness: { bookings: number; onlinePaidMinor: number };
}
const RANGES: [string, number][] = [
  ['Today', 0],
  ['7 days', 6],
  ['30 days', 29],
  ['90 days', 89],
  ['This year', -1],
];
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Platform dashboard: subscriptions, revenue and usage, from real records. */
export function AnalyticsPage() {
  const [range, setRange] = useState(29);
  const to = new Date();
  const from =
    range === -1
      ? new Date(Date.UTC(to.getUTCFullYear(), 0, 1))
      : new Date(to.getTime() - range * 86_400_000);
  const q = useQuery({
    queryKey: ['platform', 'analytics', range],
    queryFn: ({ signal }) =>
      api<Analytics>(`/platform/analytics?from=${iso(from)}&to=${iso(to)}`, { signal }),
  });
  const a = q.data;
  const max = Math.max(1, ...(a?.revenue.series.map((s) => s.amountMinor) ?? [1]));
  const kpi = (label: string, v: string | number) => (
    <Card key={label}>
      <p className="text-xs text-slate-500">{label}</p>
      <p className="text-xl font-semibold tabular">{v}</p>
    </Card>
  );
  return (
    <div className="w-full space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Subscription analytics</h1>
        <div className="flex flex-wrap gap-2">
          {RANGES.map(([label, d]) => (
            <button key={label} className={tabBtn(range === d)} onClick={() => setRange(d)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {q.isPending && <PageLoader label="Loading analytics" />}
      {q.error && <ErrorAlert error={q.error} onRetry={() => void q.refetch()} />}
      {a && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {kpi(
              'Companies',
              Object.values(a.companies).reduce((n, v) => n + v, 0),
            )}
            {kpi('Active companies', a.companies.ACTIVE ?? 0)}
            {kpi('Suspended', a.companies.SUSPENDED ?? 0)}
            {kpi('Deleted', a.companies.DEACTIVATED ?? 0)}
            {kpi('On trial', a.subscriptions.trialing)}
            {kpi('Paying', a.subscriptions.active)}
            {kpi('Past due', a.subscriptions.pastDue)}
            {kpi('Expired', a.subscriptions.expired)}
            {kpi('Monthly recurring revenue', money(a.revenue.mrrMinor, CUR))}
            {kpi('Annual recurring revenue', money(a.revenue.arrMinor, CUR))}
            {kpi('Revenue in range', money(a.revenue.inRangeMinor, CUR))}
            {kpi('Trial conversion', `${a.subscriptions.trialConversionPercent}%`)}
            {kpi('Users', a.totals.users)}
            {kpi('Terminals', a.totals.terminals)}
            {kpi('Vehicles', a.totals.vehicles)}
            {kpi(
              'Payments ok / failed / pending',
              `${a.payments.succeeded} / ${a.payments.failed} / ${a.payments.pending}`,
            )}
          </div>
          <Card title="Subscription revenue by day">
            {a.revenue.series.length === 0 ? (
              <p className="text-sm text-slate-500">No payments in this period.</p>
            ) : (
              <div className="flex h-40 items-end gap-1" role="img" aria-label="Revenue per day">
                {a.revenue.series.map((s) => (
                  <div
                    key={s.day}
                    title={`${s.day}: ${money(s.amountMinor, CUR)}`}
                    className="min-w-1 flex-1 rounded-t bg-brand-600"
                    style={{ height: `${Math.max(4, (s.amountMinor / max) * 100)}%` }}
                  />
                ))}
              </div>
            )}
          </Card>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Subscribers by plan">
              <ul className="space-y-2 text-sm">
                {a.byPlan.map((p) => (
                  <li key={p.planId} className="flex justify-between gap-2">
                    <span>{p.name}</span>
                    <span className="text-slate-500">
                      {p.subscribers} companies · {p.trialing} trial · {money(p.mrrMinor, CUR)} MRR
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
            <Card title="Needs attention">
              <ul className="space-y-1 text-sm">
                {a.overdue.map((c) => (
                  <li key={c.tenantId}>
                    {c.company}{' '}
                    <Badge tone="red" icon={null}>
                      {c.status.toLowerCase().replace('_', ' ')}
                    </Badge>
                  </li>
                ))}
                {a.upcomingRenewals.map((c) => (
                  <li key={c.tenantId}>
                    {c.company} renews {new Date(c.on).toLocaleDateString()}
                  </li>
                ))}
                {a.overdue.length + a.upcomingRenewals.length === 0 && (
                  <li className="text-slate-500">Nothing right now.</li>
                )}
              </ul>
            </Card>
          </div>
          <Card title="Companies' own business (not platform revenue)">
            <p className="text-sm">
              {a.tenantBusiness.bookings} bookings in total ·{' '}
              {money(a.tenantBusiness.onlinePaidMinor, CUR)} paid online into the companies' own
              accounts.
            </p>
          </Card>
        </>
      )}
    </div>
  );
}
