import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PhoneInput } from '../../components/ui/PhoneInput';
import { Printer, Receipt, RotateCcw } from 'lucide-react';
import { useRef, useState } from 'react';
import { Alert, ErrorAlert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Field } from '../../components/ui/Field';
import { PageLoader } from '../../components/ui/Spinner';
import { useToast } from '../../components/ui/Toast';
import { api } from '../../lib/api';
import { DeskPaymentDialog, type DeskPaymentBooking } from './DeskPaymentDialog';
import { can, useCompany } from './company-context';

const MAX_SEATS = 8;
const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
const money = (minor: number, currency: string) =>
  `${currency} ${(minor / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

interface TripRow {
  id: string;
  route: string;
  departureAt: string;
  status: string;
  vehicleId: string | null;
}
interface SeatMap {
  sellable: boolean;
  seats: { label: string; accessible: boolean; status: 'AVAILABLE' | 'TAKEN' }[];
}
interface Sale {
  id: string;
  reference: string;
  totalMinor: number;
  currency: string;
}

/**
 * Point of sale for the bus terminal: a cashier sells a ticket to someone standing at the counter
 * (no phone or account needed), takes the money, and prints the ticket. It is the same booking, seat
 * hold and payment rules as buying online, done on the customer's behalf.
 */
export function PosPage() {
  const { tenantId, access } = useCompany();
  const toast = useToast();
  const qc = useQueryClient();
  const canSell = can(access, 'booking.manage') && can(access, 'payment.collect');

  const profile = useQuery({
    queryKey: ['company', tenantId, 'profile'],
    queryFn: ({ signal }) => api<{ timezone: string }>(`/tenants/${tenantId}/profile`, { signal }),
  });
  const tz = profile.data?.timezone ?? 'UTC';
  const fmt = (iso: string) =>
    new Intl.DateTimeFormat(undefined, {
      timeZone: tz,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));

  const trips = useQuery({
    queryKey: ['company', tenantId, 'sellable-trips'],
    queryFn: ({ signal }) =>
      api<{ trips: TripRow[] }>(
        `/tenants/${tenantId}/trips?from=${today()}&to=${plusDays(14)}&limit=100`,
        { signal },
      ),
  });
  const sellable = (trips.data?.trips ?? []).filter(
    (t) =>
      ['SCHEDULED', 'BOARDING'].includes(t.status) &&
      t.vehicleId &&
      new Date(t.departureAt) > new Date(),
  );

  const [tripId, setTripId] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [customer, setCustomer] = useState({ name: '', phone: '' });
  const [error, setError] = useState<string | null>(null);
  const [sale, setSale] = useState<Sale | null>(null);
  const [paying, setPaying] = useState<DeskPaymentBooking | null>(null);
  const [paid, setPaid] = useState(false);
  // One key per sale: a retry after a timeout returns the same booking instead of a second one.
  const attempt = useRef(crypto.randomUUID());

  const seatMap = useQuery({
    queryKey: ['company', tenantId, 'seat-map', tripId],
    enabled: tripId !== '',
    queryFn: ({ signal }) => api<SeatMap>(`/tenants/${tenantId}/trips/${tripId}/seats`, { signal }),
  });
  const trip = sellable.find((t) => t.id === tripId);

  const reset = () => {
    setTripId('');
    setPicked([]);
    setNames({});
    setCustomer({ name: '', phone: '' });
    setSale(null);
    setPaid(false);
    setError(null);
    attempt.current = crypto.randomUUID();
    void qc.invalidateQueries({ queryKey: ['company', tenantId] });
  };

  const create = useMutation({
    mutationFn: () => {
      const name = customer.name.trim() || 'Walk-in customer';
      return api<Sale>(`/tenants/${tenantId}/bookings`, {
        method: 'POST',
        headers: { 'idempotency-key': attempt.current },
        body: {
          tripId,
          contact: { name, ...(customer.phone.trim() ? { phone: customer.phone.trim() } : {}) },
          passengers: picked.map((s) => ({
            seatLabel: s,
            fullName: (names[s] ?? '').trim() || name,
          })),
        },
      });
    },
    onSuccess: (b) => {
      setError(null);
      setSale(b);
      setPaying({
        id: b.id,
        reference: b.reference,
        totalMinor: b.totalMinor,
        currency: b.currency,
      });
    },
    onError: async (e) => {
      setError(errMsg(e));
      await seatMap.refetch(); // a 409 usually means a seat was just taken
      setPicked([]);
      attempt.current = crypto.randomUUID();
    },
  });

  if (!canSell) return <Alert tone="error">Your role cannot sell tickets at the terminal.</Alert>;

  // ---- Sale finished: print ----------------------------------------------------------------------------
  if (sale && paid) {
    const base = `/api/v1/tenants/${tenantId}/bookings/${sale.id}`;
    return (
      <div className="w-full space-y-5">
        <h1 className="text-2xl font-semibold">Point of sale</h1>
        <Card>
          <h2 className="text-lg font-semibold">Paid: {money(sale.totalMinor, sale.currency)}</h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Booking {sale.reference}. Print the ticket for the customer to board with.
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <a
              className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-brand-600 px-5 text-sm font-semibold text-white hover:bg-brand-700"
              href={`${base}/tickets.pdf`}
              target="_blank"
              rel="noreferrer"
            >
              <Printer aria-hidden="true" className="size-4" />
              Print ticket
            </a>
            <a
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-5 text-sm font-semibold dark:border-slate-600"
              href={`${base}/receipt.pdf`}
              target="_blank"
              rel="noreferrer"
            >
              <Receipt aria-hidden="true" className="size-4" />
              Receipt
            </a>
            <Button variant="secondary" onClick={reset}>
              <RotateCcw aria-hidden="true" className="size-4" />
              New sale
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  const valid = tripId !== '' && picked.length > 0;
  return (
    <div className="w-full space-y-5">
      <div>
        <h1 className="text-2xl font-semibold">Point of sale</h1>
        <p className="text-sm text-slate-700 dark:text-slate-300">
          Sell a ticket to a customer at the terminal. They need no phone or account: choose the
          trip and seats, take payment and print the ticket.
        </p>
      </div>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <Card title="1. Choose the trip">
          {trips.isPending && <PageLoader label="Loading trips" />}
          {trips.error && <ErrorAlert error={trips.error} onRetry={() => void trips.refetch()} />}
          {trips.data && sellable.length === 0 && (
            <Alert tone="info">No trips are on sale right now.</Alert>
          )}
          <ul className="max-h-[28rem] space-y-2 overflow-y-auto">
            {sellable.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  aria-pressed={tripId === t.id}
                  onClick={() => {
                    setTripId(t.id);
                    setPicked([]);
                    setError(null);
                  }}
                  className={`w-full rounded-xl border p-3 text-left text-sm ${tripId === t.id ? 'border-brand-600 bg-brand-50 dark:bg-slate-800' : 'border-slate-200 dark:border-slate-700'}`}
                >
                  <span className="block font-medium">{t.route}</span>
                  <span className="text-xs text-slate-500">{fmt(t.departureAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </Card>

        <Card title="2. Seats and customer">
          {!tripId && <p className="text-sm text-slate-500">Choose a trip first.</p>}
          {tripId && seatMap.isPending && <PageLoader label="Loading seats" />}
          {seatMap.error && <ErrorAlert error={seatMap.error} />}
          {seatMap.data && !seatMap.data.sellable && (
            <Alert tone="info">This trip cannot be sold right now.</Alert>
          )}
          {seatMap.data?.sellable && (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (valid && !create.isPending) create.mutate();
              }}
            >
              <p className="text-sm font-medium">
                {trip?.route} · {trip ? fmt(trip.departureAt) : ''}
              </p>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Seats">
                {seatMap.data.seats.map((s) => {
                  const on = picked.includes(s.label);
                  return (
                    <button
                      key={s.label}
                      type="button"
                      disabled={s.status === 'TAKEN' || (!on && picked.length >= MAX_SEATS)}
                      aria-pressed={on}
                      aria-label={`Seat ${s.label}${s.status === 'TAKEN' ? ', taken' : ''}${s.accessible ? ', accessible' : ''}`}
                      onClick={() =>
                        setPicked((p) => (on ? p.filter((x) => x !== s.label) : [...p, s.label]))
                      }
                      className={`grid size-11 place-items-center rounded-lg text-sm font-semibold ${
                        s.status === 'TAKEN'
                          ? 'cursor-not-allowed bg-slate-200 text-slate-400 line-through dark:bg-slate-800'
                          : on
                            ? 'bg-brand-600 text-white'
                            : 'border border-slate-300 hover:border-brand-600 dark:border-slate-600'
                      }`}
                    >
                      {s.label}
                    </button>
                  );
                })}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field
                  label="Customer name (optional)"
                  placeholder="Walk-in customer"
                  value={customer.name}
                  onChange={(e) => setCustomer((c) => ({ ...c, name: e.target.value }))}
                />
                <PhoneInput
                  label="Phone (optional)"
                  value={customer.phone}
                  onChange={(v) => setCustomer((c) => ({ ...c, phone: v }))}
                />
              </div>
              {picked.length > 1 && (
                <div className="space-y-2">
                  <p className="text-sm font-medium">Passenger names (optional)</p>
                  {picked.map((s) => (
                    <Field
                      key={s}
                      label={`Seat ${s}`}
                      value={names[s] ?? ''}
                      onChange={(e) => setNames((n) => ({ ...n, [s]: e.target.value }))}
                    />
                  ))}
                </div>
              )}
              {error && <Alert tone="error">{error}</Alert>}
              <Button
                type="submit"
                disabled={!valid}
                loading={create.isPending}
                loadingText="Creating…"
              >
                {picked.length > 0
                  ? `Sell ${picked.length} seat${picked.length > 1 ? 's' : ''}`
                  : 'Choose seats'}
              </Button>
            </form>
          )}
        </Card>
      </div>

      <DeskPaymentDialog
        key={paying?.id ?? 'none'}
        tenantId={tenantId}
        booking={paying}
        onClose={() => {
          // Closing without paying leaves the seats held until the hold runs out; the booking is
          // still in Bookings to be paid or cancelled.
          setPaying(null);
          if (sale && !paid) {
            toast(`Booking ${sale.reference} is held. Pay it from Bookings.`, 'info');
            reset();
          }
        }}
        onPaid={() => {
          setPaying(null);
          setPaid(true);
          toast('Payment recorded', 'success');
        }}
      />
    </div>
  );
}
