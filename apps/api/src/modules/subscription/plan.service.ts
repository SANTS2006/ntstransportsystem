import { withDb, type Db, type Tx } from '../../platform/db.js';
import { mapDbErrors } from '../../platform/db-errors.js';
import { AppError } from '../../platform/errors.js';
import { writeAudit } from '../audit/audit.js';
import type { Mailer } from '../notifications/mailer.js';
import { FEATURE_KEYS, usageOf } from './entitlements.js';

export type Interval = 'MONTHLY' | 'ANNUAL';
const DAY = 86_400_000;
/** A price rise that touches paying companies must be announced this long before it takes effect. */
export const PRICE_NOTICE_DAYS = 30;

export interface PlanInput {
  code: string;
  name: string;
  description?: string | undefined;
  currency: string;
  maxUsers: number;
  maxLocations: number;
  maxVehicles: number;
  trialDays: number;
  features: string[];
  visible: boolean;
  monthlyMinor: number;
  annualMinor?: number | undefined;
}

/** The price in force for a plan and interval at a moment: the newest version already effective. */
export async function currentPrice(tx: Tx, planId: string, interval: Interval, at = new Date()) {
  return tx.planPrice.findFirst({
    where: { planId, interval, effectiveFrom: { lte: at } },
    orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
  });
}

const checkFeatures = (features: string[]) => {
  const bad = features.filter((f) => !(FEATURE_KEYS as string[]).includes(f));
  if (bad.length) throw AppError.validation(`Unknown feature: ${bad.join(', ')}`);
};

export class PlanService {
  constructor(
    private readonly db: Db,
    private readonly mailer?: Mailer,
  ) {}

  private audit(
    tx: Tx,
    actor: string,
    action: string,
    planId: string,
    summary: Record<string, string | number | boolean | null> = {},
    requestId?: string,
  ) {
    return writeAudit(tx, {
      action: `platform.plan_${action}`,
      outcome: 'SUCCESS',
      actorUserId: actor,
      targetType: 'plan',
      targetId: planId,
      requestId,
      summary,
    });
  }

  private async dto(tx: Tx, p: Awaited<ReturnType<Tx['plan']['findFirstOrThrow']>>) {
    const [monthly, annual, subs, active, trials] = await Promise.all([
      currentPrice(tx, p.id, 'MONTHLY'),
      currentPrice(tx, p.id, 'ANNUAL'),
      tx.subscription.count({ where: { planId: p.id } }),
      tx.subscription.count({ where: { planId: p.id, status: 'ACTIVE' } }),
      tx.subscription.count({ where: { planId: p.id, status: 'TRIALING' } }),
    ]);
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      description: p.description,
      currency: p.currency,
      status: p.status,
      visible: p.visible,
      maxUsers: p.maxUsers,
      maxLocations: p.maxLocations,
      maxVehicles: p.maxVehicles,
      trialDays: p.trialDays,
      features: p.features,
      monthlyMinor: monthly?.amountMinor ?? null,
      annualMinor: annual?.amountMinor ?? null,
      subscribers: subs,
      activeSubscribers: active,
      trialSubscribers: trials,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
    };
  }

  async list(includeArchived: boolean) {
    return withDb(this.db, { platform: true }, async (tx) => {
      const plans = await tx.plan.findMany({
        where: includeArchived ? {} : { status: { not: 'ARCHIVED' } },
        orderBy: { createdAt: 'asc' },
      });
      return Promise.all(plans.map((p) => this.dto(tx, p)));
    });
  }

  async get(id: string) {
    return withDb(this.db, { platform: true }, async (tx) => {
      const p = await tx.plan.findUnique({ where: { id } });
      if (!p) throw AppError.notFound();
      const [prices, subscribers, revenue] = await Promise.all([
        tx.planPrice.findMany({ where: { planId: id }, orderBy: { createdAt: 'desc' }, take: 100 }),
        tx.subscription.findMany({
          where: { planId: id },
          include: { tenant: { select: { id: true, name: true, slug: true } } },
          orderBy: { createdAt: 'desc' },
          take: 100,
        }),
        tx.subscriptionInvoice.aggregate({
          where: { planId: id, status: 'PAID' },
          _sum: { amountMinor: true },
          _count: true,
        }),
      ]);
      const invoices = await tx.subscriptionInvoice.count({ where: { planId: id } });
      return {
        ...(await this.dto(tx, p)),
        invoiceCount: invoices,
        paidInvoices: revenue._count,
        revenueMinor: revenue._sum.amountMinor ?? 0,
        prices: prices.map((x) => ({
          id: x.id,
          interval: x.interval,
          amountMinor: x.amountMinor,
          previousMinor: x.previousMinor,
          currency: x.currency,
          effectiveFrom: x.effectiveFrom.toISOString(),
          reason: x.reason,
          createdBy: x.createdBy,
          createdAt: x.createdAt.toISOString(),
        })),
        companies: subscribers.map((x) => ({
          tenantId: x.tenant.id,
          name: x.tenant.name,
          slug: x.tenant.slug,
          status: x.status,
          interval: x.interval,
          priceMinor: x.priceMinor,
        })),
      };
    });
  }

  async create(actor: string, input: PlanInput, requestId?: string) {
    checkFeatures(input.features);
    return mapDbErrors(
      () =>
        withDb(this.db, { platform: true, userId: actor }, async (tx) => {
          const p = await tx.plan.create({
            data: {
              code: input.code,
              name: input.name,
              description: input.description ?? null,
              currency: input.currency,
              maxUsers: input.maxUsers,
              maxLocations: input.maxLocations,
              maxVehicles: input.maxVehicles,
              trialDays: input.trialDays,
              features: input.features,
              visible: input.visible,
            },
          });
          const now = new Date();
          const rows = [
            { interval: 'MONTHLY' as const, amountMinor: input.monthlyMinor },
            ...(input.annualMinor !== undefined
              ? [{ interval: 'ANNUAL' as const, amountMinor: input.annualMinor }]
              : []),
          ];
          await tx.planPrice.createMany({
            data: rows.map((r) => ({
              planId: p.id,
              interval: r.interval,
              amountMinor: r.amountMinor,
              currency: input.currency,
              effectiveFrom: now,
              reason: 'Initial price',
              createdBy: actor,
            })),
          });
          await this.audit(tx, actor, 'created', p.id, { code: p.code }, requestId);
          return this.dto(tx, p);
        }),
      {
        unique: 'A plan with this code already exists',
        check: 'The code, name, limits or currency are not valid',
      },
    );
  }

  /** Details and limits. Existing subscribers see the new limits at once; their prices do not move. */
  async update(
    actor: string,
    id: string,
    patch: {
      [K in keyof Omit<PlanInput, 'monthlyMinor' | 'annualMinor' | 'currency'>]?:
        Omit<PlanInput, 'monthlyMinor' | 'annualMinor' | 'currency'>[K] | undefined;
    },
    requestId?: string,
  ) {
    if (patch.features) checkFeatures(patch.features);
    return mapDbErrors(
      () =>
        withDb(this.db, { platform: true, userId: actor }, async (tx) => {
          const p = await tx.plan.findUnique({ where: { id } });
          if (!p) throw AppError.notFound();
          if (patch.code && patch.code !== p.code) {
            const used =
              (await tx.subscription.count({ where: { planId: id } })) +
              (await tx.subscriptionInvoice.count({ where: { planId: id } }));
            if (used > 0)
              throw AppError.conflict('The code of a plan that has been used cannot change');
          }
          const data = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
          if (Object.keys(data).length === 0) throw AppError.validation('Nothing to update');
          const u = await tx.plan.update({ where: { id }, data });
          await this.audit(
            tx,
            actor,
            'updated',
            id,
            { fields: Object.keys(data).join(',') },
            requestId,
          );
          return this.dto(tx, u);
        }),
      {
        unique: 'A plan with this code already exists',
        check: 'The code, name or limits are not valid',
      },
    );
  }

  /**
   * Adds a price version. History is kept and invoices already issued never change. A rise that
   * reaches paying companies needs confirmation and notice (PRICE_NOTICE_DAYS) before it applies;
   * those companies move to the new price at their next renewal, not in the middle of a period.
   */
  async setPrice(
    actor: string,
    id: string,
    input: {
      interval: Interval;
      amountMinor: number;
      effectiveFrom?: Date | undefined;
      reason: string;
      confirmAffected?: boolean | undefined;
    },
    requestId?: string,
  ) {
    const out = await withDb(this.db, { platform: true, userId: actor }, async (tx) => {
      const p = await tx.plan.findUnique({ where: { id } });
      if (!p) throw AppError.notFound();
      const now = new Date();
      const effectiveFrom = input.effectiveFrom ?? now;
      if (effectiveFrom.getTime() < now.getTime() - 60_000)
        throw AppError.validation('The effective date cannot be in the past');
      const before = await currentPrice(tx, id, input.interval, now);
      const affected = await tx.subscription.findMany({
        where: {
          planId: id,
          interval: input.interval,
          status: { in: ['ACTIVE', 'TRIALING', 'PAST_DUE'] },
        },
        select: { tenantId: true },
      });
      const rise = before !== null && input.amountMinor > before.amountMinor;
      if (rise && affected.length > 0) {
        if (!input.confirmAffected)
          throw AppError.conflict(
            `This raises the price for ${affected.length} paying ${affected.length === 1 ? 'company' : 'companies'}. Confirm to continue.`,
          );
        if (effectiveFrom.getTime() < now.getTime() + PRICE_NOTICE_DAYS * DAY)
          throw AppError.validation(
            `A price rise for existing subscribers needs at least ${PRICE_NOTICE_DAYS} days' notice. Choose a later effective date.`,
          );
      }
      await tx.planPrice.create({
        data: {
          planId: id,
          interval: input.interval,
          amountMinor: input.amountMinor,
          currency: p.currency,
          effectiveFrom,
          previousMinor: before?.amountMinor ?? null,
          reason: input.reason,
          createdBy: actor,
        },
      });
      await this.audit(
        tx,
        actor,
        'price_changed',
        id,
        {
          interval: input.interval,
          from: before?.amountMinor ?? null,
          to: input.amountMinor,
          effectiveFrom: effectiveFrom.toISOString(),
          affected: affected.length,
        },
        requestId,
      );
      return {
        plan: p,
        before: before?.amountMinor ?? null,
        effectiveFrom,
        tenantIds: affected.map((a) => a.tenantId),
      };
    });
    // Tell the companies, before the new price applies to them.
    if (out.tenantIds.length > 0) await this.notifyPrice(out, input);
    return this.get(id);
  }

  private async notifyPrice(
    out: {
      plan: { name: string; currency: string };
      before: number | null;
      effectiveFrom: Date;
      tenantIds: string[];
    },
    input: { interval: Interval; amountMinor: number; reason: string },
  ) {
    if (!this.mailer) return;
    const fmt = (n: number | null) =>
      n === null
        ? 'n/a'
        : `${out.plan.currency} ${(n / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
    const emails = await withDb(this.db, { platform: true }, (tx) =>
      tx.membership.findMany({
        where: {
          tenantId: { in: out.tenantIds },
          status: 'ACTIVE',
          role: { permissions: { some: { permission: 'billing.manage' } } },
        },
        select: { user: { select: { email: true } } },
        take: 500,
      }),
    );
    const message = `The ${input.interval.toLowerCase()} price of the ${out.plan.name} plan changes.\n\nCurrent price: ${fmt(out.before)}\nNew price: ${fmt(input.amountMinor)}\nFrom: ${out.effectiveFrom.toISOString().slice(0, 10)}\n\nYou keep your current price until your next renewal on or after that date. Reason: ${input.reason}`;
    for (const e of new Set(emails.map((m) => m.user.email).filter((x): x is string => !!x))) {
      try {
        await this.mailer.send({
          to: e,
          template: 'platform-message',
          data: { subject: `Price change for the ${out.plan.name} plan`, message },
        });
      } catch {
        /* a failed notice never blocks the price change */
      }
    }
  }

  async setStatus(
    actor: string,
    id: string,
    status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED',
    requestId?: string,
  ) {
    return withDb(this.db, { platform: true, userId: actor }, async (tx) => {
      const p = await tx.plan.findUnique({ where: { id } });
      if (!p) throw AppError.notFound();
      if (p.status === status) return this.dto(tx, p);
      const u = await tx.plan.update({
        where: { id },
        data: { status, archivedAt: status === 'ARCHIVED' ? new Date() : null },
      });
      await this.audit(
        tx,
        actor,
        `status_${status.toLowerCase()}`,
        id,
        { from: p.status },
        requestId,
      );
      return this.dto(tx, u);
    });
  }

  /** What deleting would touch: the dialog shows this before anyone confirms. */
  async deletionImpact(id: string) {
    return withDb(this.db, { platform: true }, async (tx) => {
      const p = await tx.plan.findUnique({ where: { id }, select: { code: true, name: true } });
      if (!p) throw AppError.notFound();
      const [subscribers, active, invoices, payments] = await Promise.all([
        tx.subscription.count({ where: { planId: id } }),
        tx.subscription.count({
          where: { planId: id, status: { in: ['ACTIVE', 'TRIALING', 'PAST_DUE'] } },
        }),
        tx.subscriptionInvoice.count({ where: { planId: id } }),
        tx.subscriptionPayment.count({ where: { invoice: { planId: id } } }),
      ]);
      return {
        ...p,
        subscribers,
        activeSubscribers: active,
        invoices,
        payments,
        deletable: subscribers + invoices === 0,
      };
    });
  }

  /** Permanent deletion only for a plan nobody ever used; anything else must be archived. */
  async remove(actor: string, id: string, requestId?: string) {
    await withDb(this.db, { platform: true, userId: actor }, async (tx) => {
      const p = await tx.plan.findUnique({ where: { id } });
      if (!p) throw AppError.notFound();
      const used =
        (await tx.subscription.count({ where: { planId: id } })) +
        (await tx.subscription.count({ where: { scheduledPlanId: id } })) +
        (await tx.subscriptionInvoice.count({ where: { planId: id } }));
      if (used > 0)
        throw AppError.conflict(
          'This plan has subscribers or invoices, so it cannot be deleted. Archive it instead: new companies cannot choose it and existing records stay intact.',
        );
      await tx.planPrice.deleteMany({ where: { planId: id } });
      await tx.plan.delete({ where: { id } });
      await this.audit(tx, actor, 'deleted', id, { code: p.code }, requestId);
    });
  }

  /**
   * Moves every subscriber of a retiring plan to another. Preview first: it lists who would move,
   * the price and limit differences, and who cannot move yet because their usage exceeds the new
   * limits (nothing of theirs is ever removed). Confirming moves the others and records each one.
   */
  async migrate(
    actor: string,
    fromId: string,
    input: { toPlanId: string; confirm: boolean; reason: string },
    requestId?: string,
  ) {
    if (fromId === input.toPlanId) throw AppError.validation('Choose a different plan');
    return withDb(this.db, { platform: true, userId: actor }, async (tx) => {
      const [from, to] = await Promise.all([
        tx.plan.findUnique({ where: { id: fromId } }),
        tx.plan.findUnique({ where: { id: input.toPlanId } }),
      ]);
      if (!from || !to) throw AppError.notFound();
      if (to.status === 'ARCHIVED') throw AppError.validation('The replacement plan is archived');
      if (to.currency !== from.currency)
        throw AppError.validation('The replacement plan must use the same currency');
      const subs = await tx.subscription.findMany({
        where: { planId: fromId },
        include: { tenant: { select: { name: true } } },
      });
      const lostFeatures = from.features.filter((f) => !to.features.includes(f));
      const rows = [];
      for (const s of subs) {
        const newPrice = await currentPrice(tx, to.id, s.interval);
        const usage = await usageOf(tx, s.tenantId);
        const blockers: string[] = [];
        if (!newPrice) blockers.push(`The new plan has no ${s.interval.toLowerCase()} price`);
        if (usage.users > to.maxUsers)
          blockers.push(`${usage.users} users, the new plan allows ${to.maxUsers}`);
        if (usage.locations > to.maxLocations)
          blockers.push(`${usage.locations} terminals, the new plan allows ${to.maxLocations}`);
        if (usage.vehicles > to.maxVehicles)
          blockers.push(`${usage.vehicles} vehicles, the new plan allows ${to.maxVehicles}`);
        rows.push({
          tenantId: s.tenantId,
          name: s.tenant.name,
          status: s.status,
          interval: s.interval,
          oldPriceMinor: s.priceMinor,
          newPriceMinor: newPrice?.amountMinor ?? null,
          usage,
          blockers,
        });
      }
      const movable = rows.filter((r) => r.blockers.length === 0);
      if (input.confirm) {
        for (const r of movable) {
          // The agreed price stays until the next renewal; only the plan (limits, features) changes.
          await tx.subscription.update({
            where: { tenantId: r.tenantId },
            data: { planId: to.id },
          });
          await tx.subscriptionHistory.create({
            data: {
              tenantId: r.tenantId,
              event: 'plan_migrated',
              fromPlanId: from.id,
              toPlanId: to.id,
              actorUserId: actor,
              note: input.reason,
            },
          });
        }
        await this.audit(
          tx,
          actor,
          'migrated',
          fromId,
          {
            to: to.id,
            moved: movable.length,
            skipped: rows.length - movable.length,
            reason: input.reason,
          },
          requestId,
        );
      }
      return {
        confirmed: input.confirm,
        from: { id: from.id, name: from.name },
        to: { id: to.id, name: to.name },
        limits: {
          users: [from.maxUsers, to.maxUsers],
          locations: [from.maxLocations, to.maxLocations],
          vehicles: [from.maxVehicles, to.maxVehicles],
        },
        lostFeatures,
        gainedFeatures: to.features.filter((f) => !from.features.includes(f)),
        companies: rows,
        moved: input.confirm ? movable.length : 0,
        wouldMove: movable.length,
      };
    });
  }
}
