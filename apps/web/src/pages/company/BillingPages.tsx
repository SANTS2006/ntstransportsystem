import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { useAuth } from '../../auth/AuthProvider';
import { Withdrawals } from '../../components/finance/Withdrawals';
import { Alert, ErrorAlert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Badge, Card } from '../../components/ui/Card';
import { PageLoader } from '../../components/ui/Spinner';
import { useToast } from '../../components/ui/Toast';
import { api } from '../../lib/api';
import { money } from '../../lib/format';
import { useCompany } from './company-context';

interface Billing {
  subscription: {
    status: string;
    blocked: boolean;
    interval: 'MONTHLY' | 'ANNUAL';
    priceMinor: number;
    currency: string;
    trialEndsAt: string | null;
    currentPeriodEnd: string | null;
    scheduledPlanId: string | null;
    plan: {
      id: string;
      name: string;
      maxUsers: number;
      maxLocations: number;
      maxVehicles: number;
      features: string[];
    };
  } | null;
  usage: { users: number; locations: number; vehicles: number };
  invoices: {
    id: string;
    number: string;
    kind: string;
    plan: string;
    interval: string;
    periodStart: string;
    periodEnd: string;
    amountMinor: number;
    currency: string;
    status: 'OPEN' | 'PAID' | 'VOID';
    dueAt: string;
    paidAt: string | null;
  }[];
  payments: {
    id: string;
    reference: string;
    amountMinor: number;
    currency: string;
    status: string;
    createdAt: string;
  }[];
}
interface PlanOption {
  id: string;
  name: string;
  description: string | null;
  currency: string;
  maxUsers: number;
  maxLocations: number;
  maxVehicles: number;
  features: string[];
  monthlyMinor: number | null;
  annualMinor: number | null;
}
const STATUS_TONE: Record<string, 'green' | 'amber' | 'red' | 'slate'> = {
  ACTIVE: 'green',
  TRIALING: 'amber',
  PAST_DUE: 'red',
  EXPIRED: 'red',
  SUSPENDED: 'red',
  CANCELLED: 'slate',
};
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString() : '—');
const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

function Meter({ label, used, max }: { label: string; used: number; max: number }) {
  const pct = Math.min(100, Math.round((used / Math.max(1, max)) * 100));
  return (
    <div>
      <div className="flex justify-between text-sm">
        <span>{label}</span>
        <span className="tabular font-medium">
          {used} / {max}
        </span>
      </div>
      <div
        className="mt-1 h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700"
        role="progressbar"
        aria-valuenow={used}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-label={label}
      >
        <div
          className={`h-full ${pct >= 90 ? 'bg-red-600' : pct >= 75 ? 'bg-amber-500' : 'bg-brand-600'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      {pct >= 80 && (
        <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
          You are close to your plan limit. Consider upgrading.
        </p>
      )}
    </div>
  );
}

/** The company's billing portal. It stays open when the subscription has lapsed, so it can be paid. */
export function BillingPage() {
  const { tenantId } = useCompany();
  const toast = useToast();
  const qc = useQueryClient();
  const base = `/tenants/${tenantId}/billing`;
  const q = useQuery({
    queryKey: ['company', tenantId, 'billing'],
    queryFn: ({ signal }) => api<Billing>(base, { signal }),
  });
  const plans = useQuery({
    queryKey: ['company', tenantId, 'billing-plans'],
    queryFn: ({ signal }) => api<{ plans: PlanOption[] }>(`${base}/plans`, { signal }),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['company', tenantId] });
  const [interval, setInterval] = useState<'MONTHLY' | 'ANNUAL'>('MONTHLY');
  const pay = useMutation({
    mutationFn: (id: string) =>
      api<{ redirectUrl: string }>(`${base}/invoices/${id}/pay`, { method: 'POST', body: {} }),
    onSuccess: (r) => {
      window.location.assign(r.redirectUrl);
    },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const check = useMutation({
    mutationFn: (id: string) =>
      api<{ result: string }>(`${base}/payments/${id}/refresh`, { method: 'POST', body: {} }),
    onSuccess: async (r) => {
      toast(
        r.result === 'paid' || r.result === 'already'
          ? 'Payment confirmed'
          : `Payment status: ${r.result}`,
        r.result === 'paid' ? 'success' : 'info',
      );
      await refresh();
    },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const change = useMutation({
    mutationFn: (v: { planId: string }) =>
      api<{ applied: string; invoiceId: string | null; effectiveAt?: string }>(
        `${base}/change-plan`,
        { method: 'POST', body: { planId: v.planId, interval } },
      ),
    onSuccess: async (r) => {
      toast(
        r.applied === 'now'
          ? 'Plan changed'
          : r.applied === 'at_period_end'
            ? `Your plan changes on ${day(r.effectiveAt ?? null)}`
            : 'Invoice created. Pay it to switch.',
        'success',
      );
      await refresh();
    },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const [params] = useSearchParams();
  const returned = params.get('result');
  const b = q.data;
  const sub = b?.subscription;
  const pendingId = b?.payments.find((p) => p.status === 'PENDING')?.id;
  const [checked, setChecked] = useState(false);
  if (returned === 'success' && pendingId && !checked && !check.isPending) {
    setChecked(true);
    check.mutate(pendingId);
  }
  return (
    <div className="w-full space-y-5">
      <h1 className="text-2xl font-semibold">Billing and subscription</h1>
      {q.isPending && <PageLoader label="Loading billing" />}
      {q.error && <ErrorAlert error={q.error} onRetry={() => void q.refetch()} />}
      {b && !sub && (
        <Alert tone="info">
          Your company does not have a subscription plan yet. Contact the platform team.
        </Alert>
      )}
      {sub && b && (
        <>
          {sub.blocked && (
            <Alert tone="error">
              Your subscription is {sub.status.toLowerCase().replace('_', ' ')}, so normal use is
              paused for your staff and customers. Pay an open invoice below to resume at once. Your
              data is safe.
            </Alert>
          )}
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Your plan">
              <p className="flex flex-wrap items-center gap-2 text-lg font-semibold">
                {sub.plan.name}{' '}
                <Badge tone={STATUS_TONE[sub.status] ?? 'slate'} icon={null}>
                  {sub.status.toLowerCase().replace('_', ' ')}
                </Badge>
              </p>
              <p className="mt-1 text-sm">
                {money(sub.priceMinor, sub.currency)}{' '}
                {sub.interval === 'MONTHLY' ? 'per month' : 'per year'}
              </p>
              <dl className="mt-3 grid grid-cols-2 gap-2 text-sm">
                {sub.trialEndsAt && sub.status === 'TRIALING' && (
                  <>
                    <dt className="text-slate-500">Trial ends</dt>
                    <dd>{day(sub.trialEndsAt)}</dd>
                  </>
                )}
                <dt className="text-slate-500">Current period ends</dt>
                <dd>{day(sub.currentPeriodEnd)}</dd>
                <dt className="text-slate-500">Features</dt>
                <dd>{sub.plan.features.length ? sub.plan.features.join(', ') : 'Core features'}</dd>
              </dl>
            </Card>
            <Card title="Usage">
              <div className="space-y-4">
                <Meter label="Users" used={b.usage.users} max={sub.plan.maxUsers} />
                <Meter label="Terminals" used={b.usage.locations} max={sub.plan.maxLocations} />
                <Meter label="Vehicles" used={b.usage.vehicles} max={sub.plan.maxVehicles} />
              </div>
            </Card>
          </div>
          <Card title="Invoices">
            {b.invoices.length === 0 && <p className="text-sm text-slate-500">No invoices yet.</p>}
            <ul className="space-y-2">
              {b.invoices.map((i) => (
                <li
                  key={i.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-50 p-3 text-sm dark:bg-slate-800"
                >
                  <span>
                    <span className="block font-medium">
                      {i.number} · {i.plan}
                    </span>
                    <span className="text-xs text-slate-500">
                      {day(i.periodStart)} to {day(i.periodEnd)} · due {day(i.dueAt)}
                    </span>
                  </span>
                  <span className="flex items-center gap-3">
                    <span className="tabular font-semibold">
                      {money(i.amountMinor, i.currency)}
                    </span>
                    <Badge
                      tone={i.status === 'PAID' ? 'green' : i.status === 'OPEN' ? 'amber' : 'slate'}
                      icon={null}
                    >
                      {i.status.toLowerCase()}
                    </Badge>
                    {i.status === 'OPEN' && (
                      <Button
                        loading={pay.isPending && pay.variables === i.id}
                        onClick={() => pay.mutate(i.id)}
                      >
                        Pay now
                      </Button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
          {b.payments.some((p) => p.status === 'PENDING') && (
            <Alert tone="info">
              A payment is waiting for confirmation.{' '}
              {b.payments
                .filter((p) => p.status === 'PENDING')
                .slice(0, 1)
                .map((p) => (
                  <button
                    key={p.id}
                    className="font-semibold underline"
                    onClick={() => check.mutate(p.id)}
                  >
                    Check it now
                  </button>
                ))}
            </Alert>
          )}
          <Card title="Change plan">
            <div className="mb-3 flex gap-2">
              {(['MONTHLY', 'ANNUAL'] as const).map((i) => (
                <button
                  key={i}
                  onClick={() => setInterval(i)}
                  className={`min-h-11 rounded-lg px-4 text-sm font-medium ${interval === i ? 'bg-brand-600 text-white' : 'border border-slate-300 dark:border-slate-600'}`}
                >
                  {i === 'MONTHLY' ? 'Monthly' : 'Annual'}
                </button>
              ))}
            </div>
            <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {plans.data?.plans.map((p) => {
                const price = interval === 'MONTHLY' ? p.monthlyMinor : p.annualMinor;
                const current = p.id === sub.plan.id && interval === sub.interval;
                return (
                  <li
                    key={p.id}
                    className="rounded-xl border border-slate-200 p-4 text-sm dark:border-slate-700"
                  >
                    <p className="font-semibold">{p.name}</p>
                    <p className="text-lg font-semibold tabular">
                      {price === null ? 'Not offered' : money(price, p.currency)}
                    </p>
                    <p className="text-xs text-slate-500">
                      {p.maxUsers} users · {p.maxLocations} terminals · {p.maxVehicles} vehicles
                    </p>
                    <p className="text-xs text-slate-500">
                      {p.features.length ? p.features.join(', ') : 'Core features'}
                    </p>
                    <Button
                      className="mt-3"
                      variant={current ? 'secondary' : 'primary'}
                      disabled={current || price === null}
                      loading={change.isPending && change.variables?.planId === p.id}
                      onClick={() => change.mutate({ planId: p.id })}
                    >
                      {current ? 'Current plan' : 'Choose'}
                    </Button>
                  </li>
                );
              })}
            </ul>
            <p className="mt-3 text-xs text-slate-600 dark:text-slate-400">
              Upgrades start once the difference for the rest of the period is paid. Downgrades take
              effect at the end of the period, and only if your current use fits. Nothing of yours
              is ever deleted.
            </p>
          </Card>
        </>
      )}
    </div>
  );
}

/** Where Monime sends the payer back: on to the company's billing page, which confirms the payment. */
export function BillingReturnPage() {
  const { user } = useAuth();
  const [params] = useSearchParams();
  const slug = user?.homeCompany?.slug;
  if (!slug) return <Navigate to="/" replace />;
  return <Navigate to={`/${slug}/billing?result=${params.get('result') ?? ''}`} replace />;
}

/** A company's own business money (online ticket payments received in its own Monime account). */
export function FundsPage() {
  const { tenantId } = useCompany();
  return (
    <div className="w-full space-y-5">
      <div>
        <h1 className="text-2xl font-semibold">My business funds</h1>
        <p className="text-sm text-slate-700 dark:text-slate-300">
          Online ticket payments received in your own Monime account. This money belongs to your
          company; platform subscription revenue is separate.
        </p>
      </div>
      <Withdrawals
        base={`/tenants/${tenantId}/funds`}
        queryKey={['company', tenantId, 'funds']}
        receivedLabel="Online payments received"
      />
    </div>
  );
}
