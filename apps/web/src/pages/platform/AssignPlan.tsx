import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ErrorAlert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { useToast } from '../../components/ui/Toast';
import { api } from '../../lib/api';

/** Starts a plan (with its free trial) for a company that has none yet. */
export function AssignPlan({ tenant }: { tenant: { id: string; name: string } }) {
  const [open, setOpen] = useState(false);
  const [planId, setPlanId] = useState('');
  const [interval, setInterval] = useState('MONTHLY');
  const toast = useToast();
  const plans = useQuery({
    queryKey: ['platform', 'plans', false],
    enabled: open,
    queryFn: ({ signal }) =>
      api<{ plans: { id: string; name: string; status: string }[] }>('/platform/plans', { signal }),
  });
  const save = useMutation({
    mutationFn: () =>
      api(`/platform/tenants/${tenant.id}/subscription`, {
        method: 'POST',
        body: { planId, interval },
      }),
    onSuccess: () => {
      toast(`${tenant.name} now has a plan and a free trial`, 'success');
      setOpen(false);
    },
  });
  return (
    <>
      <Button
        variant="secondary"
        className="!min-h-9 !px-3 !text-sm whitespace-nowrap"
        onClick={() => setOpen(true)}
      >
        Assign plan
      </Button>
      <Dialog open={open} title={`Assign a plan to ${tenant.name}`} onClose={() => setOpen(false)}>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (planId && !save.isPending) save.mutate();
          }}
        >
          <p className="text-sm text-slate-700 dark:text-slate-300">
            For a company that has no subscription yet: it starts the plan's free trial. A company
            that already has one is refused.
          </p>
          <select
            aria-label="Plan"
            value={planId}
            onChange={(e) => setPlanId(e.target.value)}
            className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm dark:border-slate-600 dark:bg-slate-900"
          >
            <option value="">Choose a plan…</option>
            {plans.data?.plans
              .filter((p) => p.status === 'ACTIVE')
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
          <select
            aria-label="Billing interval"
            value={interval}
            onChange={(e) => setInterval(e.target.value)}
            className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm dark:border-slate-600 dark:bg-slate-900"
          >
            <option value="MONTHLY">Monthly</option>
            <option value="ANNUAL">Annual</option>
          </select>
          {save.error && <ErrorAlert error={save.error} />}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!planId} loading={save.isPending}>
              Start trial
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
