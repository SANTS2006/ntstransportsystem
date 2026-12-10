import { randomUUID } from 'node:crypto';
import { withDb, type Db, type Tx } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import { writeAudit } from '../audit/audit.js';

export interface Destination {
  type: 'BANK' | 'MOBILE_MONEY';
  accountName: string;
  accountNumber: string;
  provider?: string | undefined;
}
type Scope = { scope: 'PLATFORM' } | { scope: 'TENANT'; tenantId: string };

const dayKey = (d: Date) => d.toISOString().slice(0, 10);
const sum = (n: number | null | undefined) => n ?? 0;

/**
 * Money, in two completely separate places: the platform's subscription revenue (paid into the
 * platform's own Monime space) and each company's own business funds (paid into its own space).
 * A balance is always computed from confirmed payments minus withdrawals that were not refused, in
 * one transaction under a lock, so two requests at once can never take more than is there.
 */
export class FinanceService {
  constructor(private readonly db: Db) {}

  private async balance(tx: Tx, who: Scope, currency: string) {
    if (who.scope === 'PLATFORM') {
      const [paid, out] = await Promise.all([
        tx.subscriptionPayment.aggregate({
          where: { status: 'SUCCEEDED', currency },
          _sum: { amountMinor: true },
        }),
        tx.withdrawal.aggregate({
          where: { scope: 'PLATFORM', currency, status: { in: ['REQUESTED', 'COMPLETED'] } },
          _sum: { amountMinor: true },
        }),
      ]);
      return { received: sum(paid._sum.amountMinor), withdrawn: sum(out._sum.amountMinor) };
    }
    const [paid, out] = await Promise.all([
      tx.payment.aggregate({
        where: { tenantId: who.tenantId, status: 'PAID', provider: 'MONIME', currency },
        _sum: { amountMinor: true },
      }),
      tx.withdrawal.aggregate({
        where: {
          scope: 'TENANT',
          tenantId: who.tenantId,
          currency,
          status: { in: ['REQUESTED', 'COMPLETED'] },
        },
        _sum: { amountMinor: true },
      }),
    ]);
    return { received: sum(paid._sum.amountMinor), withdrawn: sum(out._sum.amountMinor) };
  }

  private ctx(who: Scope, userId: string) {
    return who.scope === 'PLATFORM'
      ? { platform: true as const, userId }
      : { tenantId: who.tenantId, userId };
  }

  async summary(who: Scope, userId: string, currency: string) {
    return withDb(this.db, this.ctx(who, userId), async (tx) => {
      const b = await this.balance(tx, who, currency);
      const where =
        who.scope === 'PLATFORM'
          ? { scope: 'PLATFORM' as const }
          : { scope: 'TENANT' as const, tenantId: who.tenantId };
      const byStatus = await tx.withdrawal.groupBy({
        by: ['status'],
        where: { ...where, currency },
        _sum: { amountMinor: true },
        _count: true,
      });
      const g = (s: string) => byStatus.find((x) => x.status === s);
      return {
        currency,
        receivedMinor: b.received,
        withdrawnMinor: sum(g('COMPLETED')?._sum.amountMinor),
        pendingMinor: sum(g('REQUESTED')?._sum.amountMinor),
        failedCount: g('FAILED')?._count ?? 0,
        availableMinor: b.received - b.withdrawn,
      };
    });
  }

  async list(who: Scope, userId: string, page: { limit: number; offset: number }) {
    const rows = await withDb(this.db, this.ctx(who, userId), (tx) =>
      tx.withdrawal.findMany({
        where:
          who.scope === 'PLATFORM'
            ? { scope: 'PLATFORM' }
            : { scope: 'TENANT', tenantId: who.tenantId },
        orderBy: { createdAt: 'desc' },
        take: page.limit,
        skip: page.offset,
      }),
    );
    return rows.map((w) => ({
      id: w.id,
      reference: w.reference,
      amountMinor: w.amountMinor,
      currency: w.currency,
      status: w.status,
      destination: w.destination as unknown as Destination,
      externalReference: w.externalReference,
      note: w.note,
      createdAt: w.createdAt.toISOString(),
      processedAt: w.processedAt?.toISOString() ?? null,
    }));
  }

  /** Reserves the money at once; the payout itself is completed (or refused) afterwards. */
  async request(
    who: Scope,
    userId: string,
    input: {
      amountMinor: number;
      currency: string;
      destination: Destination;
      idempotencyKey: string;
    },
    requestId?: string,
  ) {
    return withDb(this.db, this.ctx(who, userId), async (tx) => {
      const lock = who.scope === 'PLATFORM' ? 'withdrawal:platform' : `withdrawal:${who.tenantId}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lock}))`;
      const dup = await tx.withdrawal.findFirst({
        where: {
          scope: who.scope,
          tenantId: who.scope === 'TENANT' ? who.tenantId : null,
          idempotencyKey: input.idempotencyKey,
        },
      });
      if (dup) return { id: dup.id, reference: dup.reference, status: dup.status, duplicate: true };
      const b = await this.balance(tx, who, input.currency);
      const available = b.received - b.withdrawn;
      if (input.amountMinor > available)
        throw AppError.conflict(
          `The available balance is ${input.currency} ${(available / 100).toFixed(2)}, which is less than the amount requested.`,
        );
      const w = await tx.withdrawal.create({
        data: {
          scope: who.scope,
          tenantId: who.scope === 'TENANT' ? who.tenantId : null,
          amountMinor: input.amountMinor,
          currency: input.currency,
          destination: input.destination as never,
          reference: `wd_${randomUUID()}`,
          idempotencyKey: input.idempotencyKey,
          requestedBy: userId,
        },
      });
      await writeAudit(tx, {
        action: `${who.scope === 'PLATFORM' ? 'platform' : 'tenant'}.withdrawal_requested`,
        outcome: 'SUCCESS',
        tenantId: who.scope === 'TENANT' ? who.tenantId : null,
        actorUserId: userId,
        targetType: 'withdrawal',
        targetId: w.id,
        requestId,
        summary: { amountMinor: w.amountMinor, currency: w.currency },
      });
      return { id: w.id, reference: w.reference, status: w.status, duplicate: false };
    });
  }

  /**
   * Records the outcome of a payout made outside this system (Monime's dashboard). It is never
   * marked completed without the reference of the real payout. A refused or cancelled request
   * releases the reserved money.
   */
  async finish(
    who: Scope,
    userId: string,
    id: string,
    input: {
      outcome: 'COMPLETED' | 'FAILED' | 'CANCELLED';
      externalReference?: string | undefined;
      note?: string | undefined;
    },
    requestId?: string,
  ) {
    if (input.outcome === 'COMPLETED' && !input.externalReference)
      throw AppError.validation('Enter the reference of the payout to mark it completed');
    await withDb(this.db, this.ctx(who, userId), async (tx) => {
      const res = await tx.withdrawal.updateMany({
        where: {
          id,
          status: 'REQUESTED',
          scope: who.scope,
          ...(who.scope === 'TENANT' ? { tenantId: who.tenantId } : { tenantId: null }),
        },
        data: {
          status: input.outcome,
          externalReference: input.externalReference ?? null,
          note: input.note ?? null,
          processedBy: userId,
          processedAt: new Date(),
        },
      });
      if (res.count !== 1)
        throw AppError.conflict('This withdrawal is not waiting to be processed');
      await writeAudit(tx, {
        action: `${who.scope === 'PLATFORM' ? 'platform' : 'tenant'}.withdrawal_${input.outcome.toLowerCase()}`,
        outcome: 'SUCCESS',
        tenantId: who.scope === 'TENANT' ? who.tenantId : null,
        actorUserId: userId,
        targetType: 'withdrawal',
        targetId: id,
        requestId,
      });
    });
  }

  /** Subscription payments from every company, for the platform's finance team. */
  async subscriptionPayments(
    f: {
      status?: 'PENDING' | 'SUCCEEDED' | 'FAILED' | undefined;
      q?: string | undefined;
      from?: Date | undefined;
      to?: Date | undefined;
    },
    page: { limit: number; offset: number },
  ) {
    return withDb(this.db, { platform: true }, async (tx) => {
      const where = {
        ...(f.status ? { status: f.status } : {}),
        ...(f.from || f.to
          ? { createdAt: { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lte: f.to } : {}) } }
          : {}),
        ...(f.q
          ? {
              OR: [
                { reference: { contains: f.q, mode: 'insensitive' as const } },
                { tenant: { name: { contains: f.q, mode: 'insensitive' as const } } },
              ],
            }
          : {}),
      };
      const [rows, total] = await Promise.all([
        tx.subscriptionPayment.findMany({
          where,
          include: {
            tenant: { select: { name: true, slug: true } },
            invoice: {
              select: {
                number: true,
                kind: true,
                interval: true,
                periodStart: true,
                periodEnd: true,
                plan: { select: { name: true } },
              },
            },
          },
          orderBy: { createdAt: 'desc' },
          take: page.limit,
          skip: page.offset,
        }),
        tx.subscriptionPayment.count({ where }),
      ]);
      return {
        total,
        payments: rows.map((p) => ({
          id: p.id,
          reference: p.reference,
          company: p.tenant.name,
          slug: p.tenant.slug,
          tenantId: p.tenantId,
          plan: p.invoice.plan.name,
          invoice: p.invoice.number,
          kind: p.invoice.kind,
          interval: p.invoice.interval,
          periodStart: p.invoice.periodStart.toISOString(),
          periodEnd: p.invoice.periodEnd.toISOString(),
          amountMinor: p.amountMinor,
          currency: p.currency,
          provider: p.provider,
          providerSession: p.providerSessionId,
          status: p.status,
          createdAt: p.createdAt.toISOString(),
          confirmedAt: p.confirmedAt?.toISOString() ?? null,
        })),
      };
    });
  }

  /** Platform dashboard numbers, all from the database. Company business money is kept separate. */
  async analytics(from: Date, to: Date) {
    return withDb(this.db, { platform: true }, async (tx) => {
      const now = new Date();
      const [
        tenants,
        subs,
        users,
        locations,
        vehicles,
        paidInRange,
        payStatus,
        plans,
        wd,
        bookings,
        onlineIncome,
      ] = await Promise.all([
        tx.tenant.groupBy({ by: ['status'], _count: true }),
        tx.subscription.findMany({
          select: {
            tenantId: true,
            status: true,
            interval: true,
            priceMinor: true,
            planId: true,
            currentPeriodEnd: true,
            trialEndsAt: true,
            tenant: { select: { name: true } },
          },
        }),
        tx.membership.count({ where: { status: 'ACTIVE' } }),
        tx.location.count({ where: { kind: 'TERMINAL' } }),
        tx.vehicle.count(),
        tx.subscriptionPayment.findMany({
          where: { status: 'SUCCEEDED', confirmedAt: { gte: from, lte: to } },
          select: { amountMinor: true, confirmedAt: true, currency: true },
        }),
        tx.subscriptionPayment.groupBy({
          by: ['status'],
          where: { createdAt: { gte: from, lte: to } },
          _count: true,
        }),
        tx.plan.findMany({ select: { id: true, name: true, maxUsers: true, maxLocations: true } }),
        tx.withdrawal.groupBy({
          by: ['scope', 'status'],
          _sum: { amountMinor: true },
          _count: true,
        }),
        tx.booking.count(),
        tx.payment.aggregate({
          where: { status: 'PAID', provider: 'MONIME' },
          _sum: { amountMinor: true },
        }),
      ]);
      const counts = (k: string) => subs.filter((s) => s.status === k).length;
      const mrr = subs
        .filter((s) => s.status === 'ACTIVE')
        .reduce(
          (n, s) => n + (s.interval === 'MONTHLY' ? s.priceMinor : Math.round(s.priceMinor / 12)),
          0,
        );
      const series = new Map<string, number>();
      for (const p of paidInRange) {
        const k = dayKey(p.confirmedAt!);
        series.set(k, (series.get(k) ?? 0) + p.amountMinor);
      }
      const byPlan = plans.map((p) => {
        const mine = subs.filter((s) => s.planId === p.id);
        return {
          planId: p.id,
          name: p.name,
          subscribers: mine.length,
          active: mine.filter((s) => s.status === 'ACTIVE').length,
          trialing: mine.filter((s) => s.status === 'TRIALING').length,
          mrrMinor: mine
            .filter((s) => s.status === 'ACTIVE')
            .reduce(
              (n, s) =>
                n + (s.interval === 'MONTHLY' ? s.priceMinor : Math.round(s.priceMinor / 12)),
              0,
            ),
        };
      });
      const ps = (k: string) => payStatus.find((x) => x.status === k)?._count ?? 0;
      const w = (scope: string, status: string) =>
        sum(wd.find((x) => x.scope === scope && x.status === status)?._sum.amountMinor);
      const soon = new Date(now.getTime() + 14 * 86_400_000);
      const ended =
        counts('TRIALING') +
        counts('ACTIVE') +
        counts('CANCELLED') +
        counts('EXPIRED') +
        counts('PAST_DUE') +
        counts('SUSPENDED');
      const converted = counts('ACTIVE') + counts('PAST_DUE');
      return {
        range: { from: from.toISOString(), to: to.toISOString() },
        companies: Object.fromEntries(tenants.map((t) => [t.status, t._count])),
        subscriptions: {
          trialing: counts('TRIALING'),
          active: counts('ACTIVE'),
          pastDue: counts('PAST_DUE'),
          expired: counts('EXPIRED'),
          suspended: counts('SUSPENDED'),
          cancelled: counts('CANCELLED'),
          trialConversionPercent: ended === 0 ? 0 : Math.round((converted / ended) * 100),
        },
        totals: { users, terminals: locations, vehicles },
        revenue: {
          mrrMinor: mrr,
          arrMinor: mrr * 12,
          inRangeMinor: paidInRange.reduce((n, p) => n + p.amountMinor, 0),
          series: [...series.entries()].sort().map(([day, amountMinor]) => ({ day, amountMinor })),
        },
        payments: { succeeded: ps('SUCCEEDED'), failed: ps('FAILED'), pending: ps('PENDING') },
        byPlan,
        withdrawals: {
          platformCompletedMinor: w('PLATFORM', 'COMPLETED'),
          platformPendingMinor: w('PLATFORM', 'REQUESTED'),
        },
        upcomingRenewals: subs
          .filter((s) => s.status === 'ACTIVE' && s.currentPeriodEnd && s.currentPeriodEnd <= soon)
          .slice(0, 20)
          .map((s) => ({
            tenantId: s.tenantId,
            company: s.tenant.name,
            on: s.currentPeriodEnd!.toISOString(),
          })),
        overdue: subs
          .filter((s) => s.status === 'PAST_DUE' || s.status === 'EXPIRED')
          .slice(0, 20)
          .map((s) => ({ tenantId: s.tenantId, company: s.tenant.name, status: s.status })),
        // Companies' own business, shown apart from the platform's subscription revenue.
        tenantBusiness: { bookings, onlinePaidMinor: sum(onlineIncome._sum.amountMinor) },
      };
    });
  }
}
