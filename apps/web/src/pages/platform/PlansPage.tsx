import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { Alert, ErrorAlert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Badge, Card } from '../../components/ui/Card';
import { Dialog } from '../../components/ui/Dialog';
import { Field } from '../../components/ui/Field';
import { PageLoader } from '../../components/ui/Spinner';
import { useToast } from '../../components/ui/Toast';
import { api } from '../../lib/api';
import { money } from '../../lib/format';

interface Plan {
  id: string;
  code: string;
  name: string;
  description: string | null;
  currency: string;
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  visible: boolean;
  maxUsers: number;
  maxLocations: number;
  maxVehicles: number;
  trialDays: number;
  features: string[];
  monthlyMinor: number | null;
  annualMinor: number | null;
  subscribers: number;
  activeSubscribers: number;
  trialSubscribers: number;
}
interface Detail extends Plan {
  revenueMinor: number;
  invoiceCount: number;
  prices: {
    id: string;
    interval: string;
    amountMinor: number;
    previousMinor: number | null;
    effectiveFrom: string;
    reason: string | null;
    createdAt: string;
  }[];
  companies: {
    tenantId: string;
    name: string;
    status: string;
    interval: string;
    priceMinor: number;
  }[];
}
interface Feature {
  key: string;
  label: string;
}

const selectClass =
  'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm dark:border-slate-600 dark:bg-slate-900';
const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
const toMinor = (t: string): number | null => {
  const v = t.replace(/,/g, '').trim();
  return /^\d+(\.\d{1,2})?$/.test(v) ? Math.round(Number(v) * 100) : null;
};
const fromMinor = (n: number | null) => (n === null ? '' : (n / 100).toFixed(2));
const tone = { ACTIVE: 'green', INACTIVE: 'amber', ARCHIVED: 'slate' } as const;
const date = (iso: string) => new Date(iso).toLocaleDateString();

/** Subscription plans: details, limits, features, price history, retirement and migration. */
export function PlansPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const [archived, setArchived] = useState(false);
  const q = useQuery({
    queryKey: ['platform', 'plans', archived],
    queryFn: ({ signal }) =>
      api<{ plans: Plan[] }>(`/platform/plans${archived ? '?archived=1' : ''}`, { signal }),
  });
  const features = useQuery({
    queryKey: ['platform', 'features'],
    queryFn: ({ signal }) => api<{ features: Feature[] }>('/platform/features', { signal }),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['platform', 'plans'] });
  const [edit, setEdit] = useState<Plan | 'new' | null>(null);
  const [price, setPrice] = useState<Plan | null>(null);
  const [view, setView] = useState<Plan | null>(null);
  const [remove, setRemove] = useState<Plan | null>(null);
  const [migrate, setMigrate] = useState<Plan | null>(null);
  const status = useMutation({
    mutationFn: (v: { id: string; status: string }) =>
      api(`/platform/plans/${v.id}/status`, { method: 'POST', body: { status: v.status } }),
    onSuccess: refresh,
    onError: (e) => toast(errMsg(e), 'error'),
  });
  return (
    <div className="w-full space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Subscription plans</h1>
          <p className="text-sm text-slate-700 dark:text-slate-300">
            Prices, limits and features. New prices never change an invoice already issued.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={archived}
              onChange={(e) => setArchived(e.target.checked)}
            />
            Show archived
          </label>
          <Button onClick={() => setEdit('new')}>
            <Plus aria-hidden="true" className="size-4" /> New plan
          </Button>
        </div>
      </div>
      {q.isPending && <PageLoader label="Loading plans" />}
      {q.error && <ErrorAlert error={q.error} onRetry={() => void q.refetch()} />}
      {q.data?.plans.length === 0 && <Alert tone="info">No plans yet. Create the first one.</Alert>}
      <ul className="grid gap-4 lg:grid-cols-2">
        {q.data?.plans.map((p) => (
          <li key={p.id}>
            <Card>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-lg font-semibold">{p.name}</h2>
                  <p className="text-xs text-slate-500">
                    {p.code} · {p.currency}
                    {!p.visible && ' · hidden'}
                  </p>
                </div>
                <Badge tone={tone[p.status]} icon={null}>
                  {p.status.toLowerCase()}
                </Badge>
              </div>
              <p className="mt-3 text-sm">
                <strong>{p.monthlyMinor === null ? '—' : money(p.monthlyMinor, p.currency)}</strong>{' '}
                / month
                {p.annualMinor !== null && (
                  <>
                    {' · '}
                    <strong>{money(p.annualMinor, p.currency)}</strong> / year
                  </>
                )}
              </p>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                {p.maxUsers} users · {p.maxLocations} terminals · {p.maxVehicles} vehicles ·{' '}
                {p.trialDays}-day trial
              </p>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                {p.subscribers} companies ({p.activeSubscribers} paying, {p.trialSubscribers} on
                trial)
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => setView(p)}>
                  Details
                </Button>
                <Button variant="secondary" onClick={() => setEdit(p)}>
                  Edit
                </Button>
                <Button variant="secondary" onClick={() => setPrice(p)}>
                  Change price
                </Button>
                {p.status !== 'ACTIVE' ? (
                  <Button
                    variant="secondary"
                    loading={status.isPending && status.variables?.id === p.id}
                    onClick={() => status.mutate({ id: p.id, status: 'ACTIVE' })}
                  >
                    {p.status === 'ARCHIVED' ? 'Restore' : 'Activate'}
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    onClick={() => status.mutate({ id: p.id, status: 'INACTIVE' })}
                  >
                    Deactivate
                  </Button>
                )}
                {p.status !== 'ARCHIVED' && (
                  <Button
                    variant="secondary"
                    onClick={() => status.mutate({ id: p.id, status: 'ARCHIVED' })}
                  >
                    Archive
                  </Button>
                )}
                {p.subscribers > 0 && (
                  <Button variant="secondary" onClick={() => setMigrate(p)}>
                    Migrate subscribers
                  </Button>
                )}
                <Button variant="dangerQuiet" onClick={() => setRemove(p)}>
                  Delete
                </Button>
              </div>
            </Card>
          </li>
        ))}
      </ul>
      <PlanForm
        key={edit === 'new' ? 'new' : (edit?.id ?? 'none')}
        value={edit}
        features={features.data?.features ?? []}
        onClose={() => setEdit(null)}
        onSaved={async () => {
          setEdit(null);
          await refresh();
        }}
      />
      <PriceDialog
        key={price?.id ?? 'p'}
        plan={price}
        onClose={() => setPrice(null)}
        onSaved={refresh}
      />
      <DetailsDialog plan={view} onClose={() => setView(null)} />
      <DeleteDialog plan={remove} onClose={() => setRemove(null)} onDone={refresh} />
      <MigrateDialog
        key={migrate?.id ?? 'm'}
        from={migrate}
        plans={q.data?.plans ?? []}
        onClose={() => setMigrate(null)}
        onDone={refresh}
      />
    </div>
  );
}

function PlanForm({
  value,
  features,
  onClose,
  onSaved,
}: {
  value: Plan | 'new' | null;
  features: Feature[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const toast = useToast();
  const ex = value && value !== 'new' ? value : null;
  const [f, setF] = useState({
    code: ex?.code ?? '',
    name: ex?.name ?? '',
    description: ex?.description ?? '',
    currency: ex?.currency ?? 'SLE',
    maxUsers: String(ex?.maxUsers ?? 10),
    maxLocations: String(ex?.maxLocations ?? 3),
    maxVehicles: String(ex?.maxVehicles ?? 10),
    trialDays: String(ex?.trialDays ?? 14),
    monthly: fromMinor(ex?.monthlyMinor ?? null),
    annual: fromMinor(ex?.annualMinor ?? null),
    visible: ex?.visible ?? true,
  });
  const [feats, setFeats] = useState<string[]>(ex?.features ?? []);
  const set = (k: keyof typeof f, v: string | boolean) => setF((x) => ({ ...x, [k]: v }));
  const num = (v: string) => (/^\d+$/.test(v) ? Number(v) : NaN);
  const monthly = toMinor(f.monthly);
  const annual = f.annual.trim() === '' ? undefined : toMinor(f.annual);
  const valid =
    f.name.trim().length >= 2 &&
    /^[a-z0-9][a-z0-9_-]{1,39}$/.test(f.code.trim().toLowerCase()) &&
    [f.maxUsers, f.maxLocations, f.maxVehicles, f.trialDays].every((v) =>
      Number.isFinite(num(v)),
    ) &&
    (ex ? true : monthly !== null && annual !== null);
  const save = useMutation({
    mutationFn: () => {
      const common = {
        code: f.code.trim().toLowerCase(),
        name: f.name.trim(),
        description: f.description.trim() || undefined,
        maxUsers: num(f.maxUsers),
        maxLocations: num(f.maxLocations),
        maxVehicles: num(f.maxVehicles),
        trialDays: num(f.trialDays),
        features: feats,
        visible: f.visible,
      };
      return ex
        ? api(`/platform/plans/${ex.id}`, { method: 'PATCH', body: common })
        : api('/platform/plans', {
            method: 'POST',
            body: {
              ...common,
              currency: f.currency.trim().toUpperCase(),
              monthlyMinor: monthly,
              ...(annual !== undefined ? { annualMinor: annual } : {}),
            },
          });
    },
    onSuccess: async () => {
      toast('Plan saved', 'success');
      await onSaved();
    },
  });
  return (
    <Dialog open={value !== null} title={ex ? `Edit ${ex.name}` : 'New plan'} onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !save.isPending) save.mutate();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" value={f.name} onChange={(e) => set('name', e.target.value)} />
          <Field
            label="Code"
            hint="Letters, digits, - or _"
            value={f.code}
            onChange={(e) => set('code', e.target.value)}
          />
        </div>
        <Field
          label="Description (optional)"
          value={f.description}
          onChange={(e) => set('description', e.target.value)}
        />
        {!ex && (
          <div className="grid gap-3 sm:grid-cols-3">
            <Field
              label="Currency"
              maxLength={3}
              value={f.currency}
              onChange={(e) => set('currency', e.target.value)}
            />
            <Field
              label="Monthly price"
              inputMode="decimal"
              value={f.monthly}
              onChange={(e) => set('monthly', e.target.value)}
            />
            <Field
              label="Annual price (optional)"
              inputMode="decimal"
              value={f.annual}
              onChange={(e) => set('annual', e.target.value)}
            />
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-4">
          <Field
            label="Max users"
            inputMode="numeric"
            value={f.maxUsers}
            onChange={(e) => set('maxUsers', e.target.value)}
          />
          <Field
            label="Max terminals"
            inputMode="numeric"
            value={f.maxLocations}
            onChange={(e) => set('maxLocations', e.target.value)}
          />
          <Field
            label="Max vehicles"
            inputMode="numeric"
            value={f.maxVehicles}
            onChange={(e) => set('maxVehicles', e.target.value)}
          />
          <Field
            label="Trial days"
            inputMode="numeric"
            value={f.trialDays}
            onChange={(e) => set('trialDays', e.target.value)}
          />
        </div>
        <fieldset className="space-y-1">
          <legend className="mb-1 text-sm font-semibold">Features</legend>
          {features.map((x) => (
            <label key={x.key} className="flex min-h-9 items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={feats.includes(x.key)}
                onChange={(e) =>
                  setFeats((l) => (e.target.checked ? [...l, x.key] : l.filter((k) => k !== x.key)))
                }
              />
              {x.label}
            </label>
          ))}
        </fieldset>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={f.visible}
            onChange={(e) => set('visible', e.target.checked)}
          />
          Offer this plan to companies
        </label>
        {save.error && <ErrorAlert error={save.error} />}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!valid} loading={save.isPending} loadingText="Saving…">
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function PriceDialog({
  plan,
  onClose,
  onSaved,
}: {
  plan: Plan | null;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const toast = useToast();
  const [interval, setInterval] = useState('MONTHLY');
  const [amount, setAmount] = useState('');
  const [from, setFrom] = useState('');
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState(false);
  const minor = toMinor(amount);
  const save = useMutation({
    mutationFn: () =>
      api(`/platform/plans/${plan!.id}/prices`, {
        method: 'POST',
        body: {
          interval,
          amountMinor: minor,
          reason: reason.trim(),
          confirmAffected: confirm,
          ...(from ? { effectiveFrom: new Date(`${from}T00:00:00`).toISOString() } : {}),
        },
      }),
    onSuccess: async () => {
      toast('Price saved', 'success');
      await onSaved();
      onClose();
    },
  });
  return (
    <Dialog
      open={plan !== null}
      title={plan ? `Change price: ${plan.name}` : 'Change price'}
      onClose={onClose}
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (minor !== null && reason.trim().length >= 3 && !save.isPending) save.mutate();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="pr-int" className="mb-1 block text-sm font-semibold">
              Billing interval
            </label>
            <select
              id="pr-int"
              className={selectClass}
              value={interval}
              onChange={(e) => setInterval(e.target.value)}
            >
              <option value="MONTHLY">Monthly</option>
              <option value="ANNUAL">Annual</option>
            </select>
          </div>
          <Field
            label={`New price (${plan?.currency ?? ''})`}
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </div>
        <Field
          label="Effective from (optional)"
          type="date"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
        />
        <Field label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={confirm}
            onChange={(e) => setConfirm(e.target.checked)}
          />
          <span>
            I understand a rise affects paying companies: it needs at least 30 days' notice, they
            are emailed, and they move to the new price at their next renewal. Invoices already
            issued do not change.
          </span>
        </label>
        {save.error && <ErrorAlert error={save.error} />}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={minor === null || reason.trim().length < 3}
            loading={save.isPending}
          >
            Save price
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function DetailsDialog({ plan, onClose }: { plan: Plan | null; onClose: () => void }) {
  const q = useQuery({
    queryKey: ['platform', 'plan', plan?.id],
    enabled: plan !== null,
    queryFn: ({ signal }) => api<Detail>(`/platform/plans/${plan!.id}`, { signal }),
  });
  const d = q.data;
  return (
    <Dialog open={plan !== null} title={plan ? plan.name : 'Plan'} onClose={onClose}>
      {q.isPending && <PageLoader label="Loading" />}
      {q.error && <ErrorAlert error={q.error} />}
      {d && (
        <div className="space-y-4 text-sm">
          <p>
            Revenue from paid invoices: <strong>{money(d.revenueMinor, d.currency)}</strong> (
            {d.invoiceCount} invoices)
          </p>
          <div>
            <h3 className="mb-1 font-semibold">Price history</h3>
            <ul className="space-y-1">
              {d.prices.map((p) => (
                <li key={p.id} className="rounded-lg bg-slate-50 p-2 dark:bg-slate-800">
                  {p.interval.toLowerCase()}:{' '}
                  {p.previousMinor !== null ? `${money(p.previousMinor, d.currency)} → ` : ''}
                  <strong>{money(p.amountMinor, d.currency)}</strong> from {date(p.effectiveFrom)}
                  <span className="block text-xs text-slate-500">{p.reason}</span>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h3 className="mb-1 font-semibold">Companies on this plan</h3>
            {d.companies.length === 0 ? (
              <p className="text-slate-500">None.</p>
            ) : (
              <ul className="space-y-1">
                {d.companies.map((c) => (
                  <li key={c.tenantId} className="flex justify-between gap-2">
                    <span>{c.name}</span>
                    <span className="text-slate-500">
                      {c.status.toLowerCase()} · {c.interval.toLowerCase()} ·{' '}
                      {money(c.priceMinor, d.currency)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}

function DeleteDialog({
  plan,
  onClose,
  onDone,
}: {
  plan: Plan | null;
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const toast = useToast();
  const impact = useQuery({
    queryKey: ['platform', 'plan-impact', plan?.id],
    enabled: plan !== null,
    queryFn: ({ signal }) =>
      api<{
        code: string;
        name: string;
        subscribers: number;
        activeSubscribers: number;
        invoices: number;
        payments: number;
        deletable: boolean;
      }>(`/platform/plans/${plan!.id}/deletion-impact`, { signal }),
  });
  const del = useMutation({
    mutationFn: () => api(`/platform/plans/${plan!.id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      toast('Plan deleted', 'success');
      await onDone();
      onClose();
    },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const archive = useMutation({
    mutationFn: () =>
      api(`/platform/plans/${plan!.id}/status`, { method: 'POST', body: { status: 'ARCHIVED' } }),
    onSuccess: async () => {
      toast('Plan archived', 'success');
      await onDone();
      onClose();
    },
  });
  const i = impact.data;
  return (
    <Dialog open={plan !== null} title="Delete plan" onClose={onClose}>
      {impact.isPending && <PageLoader label="Checking" />}
      {i && (
        <div className="space-y-3 text-sm">
          <p>
            <strong>{i.name}</strong> ({i.code})
          </p>
          <ul className="list-disc pl-5">
            <li>{i.activeSubscribers} active subscribers</li>
            <li>{i.subscribers} subscriptions in total</li>
            <li>
              {i.invoices} invoices and {i.payments} payments
            </li>
          </ul>
          {i.deletable ? (
            <Alert tone="info">Nobody ever used this plan, so it can be deleted permanently.</Alert>
          ) : (
            <Alert tone="info">
              This plan has history, so it cannot be deleted. Archive it instead: companies cannot
              choose it any more, and subscribers, invoices and payments stay intact.
            </Alert>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            {i.deletable ? (
              <Button variant="danger" loading={del.isPending} onClick={() => del.mutate()}>
                Delete permanently
              </Button>
            ) : (
              <Button loading={archive.isPending} onClick={() => archive.mutate()}>
                Archive instead
              </Button>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}

interface Preview {
  confirmed: boolean;
  wouldMove: number;
  moved: number;
  limits: Record<string, [number, number]>;
  lostFeatures: string[];
  gainedFeatures: string[];
  companies: {
    tenantId: string;
    name: string;
    oldPriceMinor: number;
    newPriceMinor: number | null;
    blockers: string[];
  }[];
}

function MigrateDialog({
  from,
  plans,
  onClose,
  onDone,
}: {
  from: Plan | null;
  plans: Plan[];
  onClose: () => void;
  onDone: () => Promise<unknown>;
}) {
  const toast = useToast();
  const [to, setTo] = useState('');
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const run = useMutation({
    mutationFn: (confirm: boolean) =>
      api<Preview>(`/platform/plans/${from!.id}/migrate`, {
        method: 'POST',
        body: { toPlanId: to, confirm, reason: reason.trim() },
      }),
    onSuccess: async (r) => {
      setPreview(r);
      if (r.confirmed) {
        toast(`${r.moved} companies moved`, 'success');
        await onDone();
      }
    },
  });
  const targets = plans.filter((p) => p.id !== from?.id && p.status === 'ACTIVE');
  return (
    <Dialog
      open={from !== null}
      title={from ? `Migrate subscribers of ${from.name}` : 'Migrate'}
      onClose={onClose}
    >
      <div className="space-y-3 text-sm">
        <div>
          <label htmlFor="mg-to" className="mb-1 block font-semibold">
            Replacement plan
          </label>
          <select
            id="mg-to"
            className={selectClass}
            value={to}
            onChange={(e) => {
              setTo(e.target.value);
              setPreview(null);
            }}
          >
            <option value="">Choose…</option>
            {targets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <Field label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        <Button
          variant="secondary"
          disabled={!to || reason.trim().length < 3}
          loading={run.isPending && !preview}
          onClick={() => run.mutate(false)}
        >
          Preview impact
        </Button>
        {run.error && <ErrorAlert error={run.error} />}
        {preview && (
          <div className="space-y-2">
            <p>
              Limits (users / terminals / vehicles): {preview.limits.users?.join(' → ')} ·{' '}
              {preview.limits.locations?.join(' → ')} · {preview.limits.vehicles?.join(' → ')}
            </p>
            {preview.lostFeatures.length > 0 && (
              <p>Features lost: {preview.lostFeatures.join(', ')}</p>
            )}
            <ul className="space-y-1">
              {preview.companies.map((c) => (
                <li key={c.tenantId} className="rounded-lg bg-slate-50 p-2 dark:bg-slate-800">
                  <strong>{c.name}</strong>
                  {c.blockers.length > 0 ? (
                    <span className="block text-red-700 dark:text-red-400">
                      Cannot move yet: {c.blockers.join('; ')}
                    </span>
                  ) : (
                    <span className="block text-slate-500">
                      Can move. Keeps the agreed price until renewal.
                    </span>
                  )}
                </li>
              ))}
            </ul>
            {!preview.confirmed && (
              <Button
                loading={run.isPending}
                disabled={preview.wouldMove === 0}
                onClick={() => run.mutate(true)}
              >
                Move {preview.wouldMove} {preview.wouldMove === 1 ? 'company' : 'companies'}
              </Button>
            )}
            {preview.confirmed && (
              <Alert tone="success">
                {preview.moved} companies moved. Nothing of theirs was removed.
              </Alert>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
