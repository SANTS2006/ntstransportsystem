import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api } from '../../lib/api';
import { money } from '../../lib/format';
import { Alert, ErrorAlert } from '../ui/Alert';
import { Button } from '../ui/Button';
import { Badge, Card } from '../ui/Card';
import { Dialog } from '../ui/Dialog';
import { Field } from '../ui/Field';
import { PageLoader } from '../ui/Spinner';
import { useToast } from '../ui/Toast';

interface Summary {
  currency: string;
  receivedMinor: number;
  withdrawnMinor: number;
  pendingMinor: number;
  failedCount: number;
  availableMinor: number;
}
interface Withdrawal {
  id: string;
  reference: string;
  amountMinor: number;
  currency: string;
  status: 'REQUESTED' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  destination: { type: string; accountName: string; accountNumber: string; provider?: string };
  externalReference: string | null;
  createdAt: string;
}
const tone = { REQUESTED: 'amber', COMPLETED: 'green', FAILED: 'red', CANCELLED: 'slate' } as const;
const toMinor = (t: string): number | null => {
  const v = t.replace(/,/g, '').trim();
  return /^\d+(\.\d{1,2})?$/.test(v) && Number(v) > 0 ? Math.round(Number(v) * 100) : null;
};
const selectClass =
  'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm dark:border-slate-600 dark:bg-slate-900';

/**
 * Balance and withdrawals for one pool of money: the platform's subscription revenue, or one
 * company's own funds. The same component, pointed at different addresses, so the two never mix.
 */
export function Withdrawals({
  base,
  queryKey,
  receivedLabel,
}: {
  base: string;
  queryKey: unknown[];
  receivedLabel: string;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const summary = useQuery({
    queryKey: [...queryKey, 'summary'],
    queryFn: ({ signal }) =>
      api<Summary>(`${base}${base.endsWith('/finance') ? '/summary' : ''}`, { signal }),
  });
  const list = useQuery({
    queryKey: [...queryKey, 'list'],
    queryFn: ({ signal }) =>
      api<{ withdrawals: Withdrawal[] }>(`${base}/withdrawals?limit=50`, { signal }),
  });
  const refresh = () => qc.invalidateQueries({ queryKey });
  const [open, setOpen] = useState(false);
  const [finish, setFinish] = useState<Withdrawal | null>(null);
  const s = summary.data;
  return (
    <div className="space-y-4">
      {summary.isPending && <PageLoader label="Loading balance" />}
      {summary.error && <ErrorAlert error={summary.error} />}
      {s && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ['Available', s.availableMinor],
            [receivedLabel, s.receivedMinor],
            ['Pending withdrawals', s.pendingMinor],
            ['Withdrawn', s.withdrawnMinor],
          ].map(([label, v]) => (
            <Card key={String(label)}>
              <p className="text-xs text-slate-500">{label}</p>
              <p className="text-xl font-semibold tabular">{money(Number(v), s.currency)}</p>
            </Card>
          ))}
        </div>
      )}
      <div className="flex justify-end">
        <Button onClick={() => setOpen(true)} disabled={!s || s.availableMinor <= 0}>
          Request withdrawal
        </Button>
      </div>
      {list.data?.withdrawals.length === 0 && <Alert tone="info">No withdrawals yet.</Alert>}
      <ul className="space-y-2">
        {list.data?.withdrawals.map((w) => (
          <li key={w.id}>
            <Card>
              <div className="flex flex-wrap items-start justify-between gap-3 text-sm">
                <div>
                  <p className="font-semibold tabular">{money(w.amountMinor, w.currency)}</p>
                  <p className="text-xs text-slate-500">
                    {new Date(w.createdAt).toLocaleString()} · to {w.destination.accountName} (
                    {w.destination.accountNumber})
                  </p>
                  {w.externalReference && (
                    <p className="text-xs">Payout reference: {w.externalReference}</p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={tone[w.status]} icon={null}>
                    {w.status.toLowerCase()}
                  </Badge>
                  {w.status === 'REQUESTED' && (
                    <Button variant="secondary" onClick={() => setFinish(w)}>
                      Record outcome
                    </Button>
                  )}
                </div>
              </div>
            </Card>
          </li>
        ))}
      </ul>
      {s && (
        <RequestDialog
          open={open}
          base={base}
          currency={s.currency}
          onClose={() => setOpen(false)}
          onDone={async () => {
            setOpen(false);
            toast('Withdrawal requested. The amount is set aside.', 'success');
            await refresh();
          }}
        />
      )}
      <FinishDialog
        w={finish}
        base={base}
        onClose={() => setFinish(null)}
        onDone={async () => {
          setFinish(null);
          await refresh();
        }}
      />
    </div>
  );
}

function RequestDialog({
  open,
  base,
  currency,
  onClose,
  onDone,
}: {
  open: boolean;
  base: string;
  currency: string;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [amount, setAmount] = useState('');
  const [type, setType] = useState('MOBILE_MONEY');
  const [name, setName] = useState('');
  const [number, setNumber] = useState('');
  const [provider, setProvider] = useState('');
  const key = useRef(crypto.randomUUID());
  const minor = toMinor(amount);
  const save = useMutation({
    mutationFn: () =>
      api(`${base}/withdrawals`, {
        method: 'POST',
        headers: { 'idempotency-key': key.current },
        body: {
          amountMinor: minor,
          currency,
          destination: {
            type,
            accountName: name.trim(),
            accountNumber: number.trim(),
            ...(provider.trim() ? { provider: provider.trim() } : {}),
          },
        },
      }),
    onSuccess: async () => {
      key.current = crypto.randomUUID();
      setAmount('');
      await onDone();
    },
  });
  return (
    <Dialog open={open} title="Request a withdrawal" onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (
            minor !== null &&
            name.trim().length >= 2 &&
            number.trim().length >= 4 &&
            !save.isPending
          )
            save.mutate();
        }}
      >
        <Field
          label={`Amount (${currency})`}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <div>
          <label htmlFor="wd-type" className="mb-1 block text-sm font-semibold">
            Pay out to
          </label>
          <select
            id="wd-type"
            className={selectClass}
            value={type}
            onChange={(e) => setType(e.target.value)}
          >
            <option value="MOBILE_MONEY">Mobile money account</option>
            <option value="BANK">Bank account</option>
          </select>
        </div>
        <Field label="Account name" value={name} onChange={(e) => setName(e.target.value)} />
        <Field
          label={type === 'BANK' ? 'Account number' : 'Mobile number'}
          value={number}
          onChange={(e) => setNumber(e.target.value)}
        />
        <Field
          label="Provider or bank (optional)"
          value={provider}
          onChange={(e) => setProvider(e.target.value)}
        />
        <p className="text-xs text-slate-600 dark:text-slate-400">
          The amount is set aside now. Record the outcome here once the payout has been made, with
          its reference.
        </p>
        {save.error && <ErrorAlert error={save.error} />}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={minor === null} loading={save.isPending}>
            Request
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function FinishDialog({
  w,
  base,
  onClose,
  onDone,
}: {
  w: Withdrawal | null;
  base: string;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [outcome, setOutcome] = useState('COMPLETED');
  const [ref, setRef] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api(`${base}/withdrawals/${w!.id}/finish`, {
        method: 'POST',
        body: { outcome, ...(ref.trim() ? { externalReference: ref.trim() } : {}) },
      }),
    onSuccess: onDone,
  });
  return (
    <Dialog open={w !== null} title="Record the outcome" onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!save.isPending) save.mutate();
        }}
      >
        <div>
          <label htmlFor="fn-out" className="mb-1 block text-sm font-semibold">
            Outcome
          </label>
          <select
            id="fn-out"
            className={selectClass}
            value={outcome}
            onChange={(e) => setOutcome(e.target.value)}
          >
            <option value="COMPLETED">Paid out</option>
            <option value="FAILED">Failed (releases the money)</option>
            <option value="CANCELLED">Cancelled (releases the money)</option>
          </select>
        </div>
        {outcome === 'COMPLETED' && (
          <Field label="Payout reference" value={ref} onChange={(e) => setRef(e.target.value)} />
        )}
        {save.error && <ErrorAlert error={save.error} />}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={outcome === 'COMPLETED' && ref.trim().length < 3}
            loading={save.isPending}
          >
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
