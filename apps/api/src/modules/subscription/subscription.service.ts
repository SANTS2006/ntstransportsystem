import { randomBytes, randomUUID } from 'node:crypto';
import { withDb, type Db, type Tx } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import { writeAudit } from '../audit/audit.js';
import type { Mailer } from '../notifications/mailer.js';
import type { PaymentGateway } from '../payment/gateway.js';
import { verifyMonimeSignature } from '../payment/gateway.js';
import type { TenantScope } from '../tenants/tenant.guards.js';
import { effectiveStatus, isBlocked, usageOf } from './entitlements.js';
import { currentPrice, type Interval } from './plan.service.js';

const DAY = 86_400_000;
/** The renewal invoice is issued this long before a paid period ends. */
const INVOICE_LEAD_DAYS = 7;

export const addInterval = (d: Date, i: Interval) => {
  const x = new Date(d);
  x.setUTCMonth(x.getUTCMonth() + (i === 'MONTHLY' ? 1 : 12));
  return x;
};
const invoiceNumber = () =>
  `INV-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${randomBytes(3).toString('hex').toUpperCase()}`;

export interface PlatformMonime {
  spaceId: string;
  token: string;
  webhookSecret: string;
}
export interface SubscriptionOptions {
  appUrl: string;
  /** The platform's own Monime space: subscription money goes here, never to a company's space. */
  platformMonime?: PlatformMonime | undefined;
}

/**
 * Starts a company's subscription with a free trial. One subscription per company, so a trial can
 * never be started a second time. Returns null when no plan exists yet (plans are not set up).
 */
export async function startSubscription(
  tx: Tx,
  input: {
    tenantId: string;
    planId?: string | undefined;
    interval?: Interval | undefined;
    actorUserId?: string | undefined;
  },
) {
  if (await tx.subscription.findUnique({ where: { tenantId: input.tenantId } }))
    throw AppError.conflict('This company already has a subscription');
  const plan = input.planId
    ? await tx.plan.findUnique({ where: { id: input.planId } })
    : await tx.plan.findFirst({
        where: { status: 'ACTIVE', visible: true },
        orderBy: { createdAt: 'asc' },
      });
  if (input.planId && !plan) throw AppError.validation('Plan not found');
  if (!plan) return null;
  if (plan.status !== 'ACTIVE') throw AppError.validation('That plan is not available');
  const interval = input.interval ?? 'MONTHLY';
  const price = await currentPrice(tx, plan.id, interval);
  if (!price) throw AppError.validation(`That plan has no ${interval.toLowerCase()} price`);
  const now = new Date();
  const trial = plan.trialDays > 0;
  const sub = await tx.subscription.create({
    data: {
      tenantId: input.tenantId,
      planId: plan.id,
      interval,
      status: trial ? 'TRIALING' : 'EXPIRED',
      priceMinor: price.amountMinor,
      currency: plan.currency,
      trialEndsAt: trial ? new Date(now.getTime() + plan.trialDays * DAY) : now,
    },
  });
  await tx.subscriptionHistory.create({
    data: {
      tenantId: input.tenantId,
      event: trial ? 'trial_started' : 'subscription_created',
      toPlanId: plan.id,
      toStatus: sub.status,
      actorUserId: input.actorUserId ?? null,
      note: trial ? `${plan.trialDays}-day trial` : null,
    },
  });
  return sub;
}

export class SubscriptionService {
  constructor(
    private readonly db: Db,
    private readonly gateway: PaymentGateway,
    private readonly mailer: Mailer | undefined,
    private readonly opts: SubscriptionOptions,
  ) {}

  private async notify(tenantId: string, subject: string, message: string) {
    if (!this.mailer) return;
    const rows = await withDb(this.db, { platform: true }, (tx) =>
      tx.membership.findMany({
        where: {
          tenantId,
          status: 'ACTIVE',
          role: { permissions: { some: { permission: 'billing.manage' } } },
        },
        select: { user: { select: { email: true } } },
        take: 10,
      }),
    );
    for (const e of new Set(rows.map((r) => r.user.email).filter((x): x is string => !!x))) {
      try {
        await this.mailer.send({ to: e, template: 'platform-message', data: { subject, message } });
      } catch {
        /* a failed notice never blocks billing */
      }
    }
  }

  // ---- The company's own view ---------------------------------------------------------------------

  async availablePlans() {
    return withDb(this.db, { platform: true }, async (tx) => {
      const plans = await tx.plan.findMany({
        where: { status: 'ACTIVE', visible: true },
        orderBy: { createdAt: 'asc' },
      });
      return Promise.all(
        plans.map(async (p) => ({
          id: p.id,
          code: p.code,
          name: p.name,
          description: p.description,
          currency: p.currency,
          maxUsers: p.maxUsers,
          maxLocations: p.maxLocations,
          maxVehicles: p.maxVehicles,
          features: p.features,
          trialDays: p.trialDays,
          monthlyMinor: (await currentPrice(tx, p.id, 'MONTHLY'))?.amountMinor ?? null,
          annualMinor: (await currentPrice(tx, p.id, 'ANNUAL'))?.amountMinor ?? null,
        })),
      );
    });
  }

  async billing(s: TenantScope) {
    return withDb(this.db, { tenantId: s.tenantId, userId: s.userId }, async (tx) => {
      const sub = await tx.subscription.findUnique({
        where: { tenantId: s.tenantId },
        include: { plan: true },
      });
      const [invoices, payments, usage] = await Promise.all([
        tx.subscriptionInvoice.findMany({
          where: { tenantId: s.tenantId },
          include: { plan: { select: { name: true } } },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
        tx.subscriptionPayment.findMany({
          where: { tenantId: s.tenantId },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
        usageOf(tx, s.tenantId),
      ]);
      const status = sub ? effectiveStatus(sub) : null;
      return {
        subscription: sub
          ? {
              status,
              recordedStatus: sub.status,
              blocked: status ? isBlocked(status) : false,
              interval: sub.interval,
              priceMinor: sub.priceMinor,
              currency: sub.currency,
              trialEndsAt: sub.trialEndsAt?.toISOString() ?? null,
              currentPeriodStart: sub.currentPeriodStart?.toISOString() ?? null,
              currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
              scheduledPlanId: sub.scheduledPlanId,
              plan: {
                id: sub.plan.id,
                name: sub.plan.name,
                maxUsers: sub.plan.maxUsers,
                maxLocations: sub.plan.maxLocations,
                maxVehicles: sub.plan.maxVehicles,
                features: sub.plan.features,
              },
            }
          : null,
        usage,
        invoices: invoices.map((i) => ({
          id: i.id,
          number: i.number,
          kind: i.kind,
          plan: i.plan.name,
          interval: i.interval,
          periodStart: i.periodStart.toISOString(),
          periodEnd: i.periodEnd.toISOString(),
          amountMinor: i.amountMinor,
          currency: i.currency,
          status: i.status,
          dueAt: i.dueAt.toISOString(),
          paidAt: i.paidAt?.toISOString() ?? null,
        })),
        payments: payments.map((p) => ({
          id: p.id,
          reference: p.reference,
          amountMinor: p.amountMinor,
          currency: p.currency,
          status: p.status,
          createdAt: p.createdAt.toISOString(),
          confirmedAt: p.confirmedAt?.toISOString() ?? null,
        })),
      };
    });
  }

  /** Starts a Monime checkout (the platform's own space) for one invoice of this company. */
  async pay(s: TenantScope, invoiceId: string) {
    const cfg = this.opts.platformMonime;
    if (!cfg)
      throw new AppError(
        503,
        'SERVICE_UNAVAILABLE',
        'Subscription payments are not set up yet. Please contact support.',
      );
    const prepared = await withDb(
      this.db,
      { tenantId: s.tenantId, userId: s.userId },
      async (tx) => {
        const inv = await tx.subscriptionInvoice.findFirst({
          where: { id: invoiceId, tenantId: s.tenantId },
        });
        if (!inv) throw AppError.notFound();
        if (inv.status !== 'OPEN')
          throw AppError.conflict('This invoice is not waiting for payment');
        const reusable = await tx.subscriptionPayment.findFirst({
          where: {
            invoiceId,
            status: 'PENDING',
            redirectUrl: { not: null },
            createdAt: { gt: new Date(Date.now() - 30 * 60_000) },
          },
          orderBy: { createdAt: 'desc' },
        });
        if (reusable?.redirectUrl) return { redirectUrl: reusable.redirectUrl, inv, payment: null };
        const payment = await tx.subscriptionPayment.create({
          data: {
            tenantId: s.tenantId,
            invoiceId,
            amountMinor: inv.amountMinor,
            currency: inv.currency,
            reference: `sub_${randomUUID()}`,
          },
        });
        return { redirectUrl: null, inv, payment };
      },
    );
    if (prepared.redirectUrl) return { redirectUrl: prepared.redirectUrl };
    const { inv, payment } = prepared;
    try {
      const created = await this.gateway.createCheckout(
        { token: cfg.token, spaceId: cfg.spaceId },
        {
          idempotencyKey: payment!.reference,
          reference: payment!.reference,
          name: `Subscription ${inv.number}`,
          currency: inv.currency,
          lineItems: [
            {
              name: `NTS Transport subscription (${inv.interval.toLowerCase()})`,
              amountMinor: inv.amountMinor,
              quantity: 1,
              reference: inv.number,
            },
          ],
          successUrl: `${this.opts.appUrl}/billing/return?result=success`,
          cancelUrl: `${this.opts.appUrl}/billing/return?result=cancelled`,
          metadata: { kind: 'subscription', tenantId: s.tenantId, paymentId: payment!.id },
        },
      );
      await withDb(this.db, { platform: true }, (tx) =>
        tx.subscriptionPayment.update({
          where: { id: payment!.id },
          data: { providerSessionId: created.sessionId, redirectUrl: created.redirectUrl },
        }),
      );
      return { redirectUrl: created.redirectUrl };
    } catch (err) {
      await withDb(this.db, { platform: true }, (tx) =>
        tx.subscriptionPayment.update({
          where: { id: payment!.id },
          data: {
            status: 'FAILED',
            lastError: err instanceof Error ? err.message.slice(0, 200) : 'failed',
          },
        }),
      );
      throw new AppError(
        502,
        'PAYMENT_PROVIDER_ERROR' as never,
        'The payment provider could not start the payment. Please try again.',
      );
    }
  }

  /**
   * Settles a payment from what the provider says, never from what a browser or webhook claims:
   * the session must be completed for exactly the invoiced amount and currency. Safe to repeat.
   */
  async settle(paymentId: string): Promise<'paid' | 'pending' | 'failed' | 'mismatch' | 'already'> {
    const cfg = this.opts.platformMonime;
    if (!cfg)
      throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Subscription payments are not set up');
    const payment = await withDb(this.db, { platform: true }, (tx) =>
      tx.subscriptionPayment.findUnique({ where: { id: paymentId } }),
    );
    if (!payment) throw AppError.notFound();
    if (payment.status === 'SUCCEEDED') return 'already';
    if (!payment.providerSessionId) return 'pending';
    const state = await this.gateway.getCheckout(
      { token: cfg.token, spaceId: cfg.spaceId },
      payment.providerSessionId,
    );
    if (state.status === 'pending' || state.status === 'unknown') return 'pending';
    if (state.status !== 'completed') {
      await withDb(this.db, { platform: true }, (tx) =>
        tx.subscriptionPayment.updateMany({
          where: { id: paymentId, status: 'PENDING' },
          data: { status: 'FAILED', lastError: state.status },
        }),
      );
      return 'failed';
    }
    if (
      state.totalMinor !== payment.amountMinor ||
      (state.currency !== null && state.currency !== payment.currency) ||
      (state.reference !== null && state.reference !== payment.reference)
    ) {
      await withDb(this.db, { platform: true }, (tx) =>
        tx.subscriptionPayment.updateMany({
          where: { id: paymentId, status: 'PENDING' },
          data: { lastError: 'amount_mismatch' },
        }),
      );
      return 'mismatch';
    }
    const done = await withDb(this.db, { platform: true }, async (tx) => {
      const res = await tx.subscriptionPayment.updateMany({
        where: { id: paymentId, status: 'PENDING' },
        data: { status: 'SUCCEEDED', confirmedAt: new Date() },
      });
      if (res.count !== 1) return false;
      await this.applyPaidInvoice(tx, payment.invoiceId);
      await writeAudit(tx, {
        action: 'billing.payment_confirmed',
        outcome: 'SUCCESS',
        tenantId: payment.tenantId,
        targetType: 'subscription_payment',
        targetId: paymentId,
        summary: { amountMinor: payment.amountMinor, currency: payment.currency },
      });
      return true;
    });
    if (done) {
      await this.notify(
        payment.tenantId,
        'Subscription payment received',
        'Thank you. Your payment was confirmed and your subscription is active.',
      );
      return 'paid';
    }
    return 'already';
  }

  /** The money for an invoice is in: mark it paid and put the subscription in good standing. */
  private async applyPaidInvoice(tx: Tx, invoiceId: string) {
    const inv = await tx.subscriptionInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
    if (inv.status === 'PAID') return;
    const now = new Date();
    await tx.subscriptionInvoice.update({
      where: { id: inv.id },
      data: { status: 'PAID', paidAt: now },
    });
    const sub = await tx.subscription.findUnique({ where: { tenantId: inv.tenantId } });
    if (!sub) return;
    const lapsed =
      ['EXPIRED', 'PAST_DUE', 'SUSPENDED', 'TRIALING'].includes(effectiveStatus(sub, now)) ||
      !sub.currentPeriodEnd ||
      sub.currentPeriodEnd <= now;
    let data: Record<string, unknown>;
    if (inv.kind === 'UPGRADE') {
      data = { planId: inv.planId, status: 'ACTIVE' };
    } else {
      // A late or first payment starts the period now; an on-time renewal continues the old one.
      const start = lapsed ? now : inv.periodStart;
      data = {
        planId: inv.planId,
        interval: inv.interval,
        status: 'ACTIVE',
        priceMinor: inv.amountMinor,
        currentPeriodStart: start,
        currentPeriodEnd: addInterval(start, inv.interval),
        trialEndsAt: sub.trialEndsAt,
        scheduledPlanId: null,
        scheduledInterval: null,
      };
    }
    await tx.subscription.update({ where: { tenantId: inv.tenantId }, data });
    await tx.subscriptionHistory.create({
      data: {
        tenantId: inv.tenantId,
        event:
          inv.kind === 'UPGRADE' ? 'upgraded' : sub.status === 'ACTIVE' ? 'renewed' : 'activated',
        fromPlanId: sub.planId,
        toPlanId: inv.planId,
        fromStatus: sub.status,
        toStatus: 'ACTIVE',
        note: inv.number,
      },
    });
  }

  /** Webhook from the platform's Monime space. Authenticated only by the signature. */
  async handleWebhook(rawBody: Buffer, signature: string | undefined) {
    const cfg = this.opts.platformMonime;
    if (!cfg || !verifyMonimeSignature(signature, rawBody, cfg.webhookSecret))
      return { status: 401 as const, body: { status: 'invalid_signature' } };
    let sessionId: string;
    let name: string;
    try {
      const j = JSON.parse(rawBody.toString('utf8')) as {
        event?: { name?: string };
        data?: { id?: string };
      };
      name = String(j.event?.name ?? '');
      sessionId = String(j.data?.id ?? '');
    } catch {
      return { status: 400 as const, body: { status: 'invalid_payload' } };
    }
    if (!name.startsWith('checkout_session.') || !sessionId)
      return { status: 200 as const, body: { status: 'ignored' } };
    const p = await withDb(this.db, { platform: true }, (tx) =>
      tx.subscriptionPayment.findFirst({
        where: { providerSessionId: sessionId },
        select: { id: true },
      }),
    );
    if (!p) return { status: 200 as const, body: { status: 'unknown_session' } };
    try {
      return { status: 200 as const, body: { status: await this.settle(p.id) } };
    } catch {
      return { status: 503 as const, body: { status: 'provider_unavailable' } }; // retried by Monime
    }
  }

  /** A company checks a payment it started (after coming back from the payment page). */
  async refreshPayment(s: TenantScope, paymentId: string) {
    const p = await withDb(this.db, { tenantId: s.tenantId, userId: s.userId }, (tx) =>
      tx.subscriptionPayment.findFirst({
        where: { id: paymentId, tenantId: s.tenantId },
        select: { id: true },
      }),
    );
    if (!p) throw AppError.notFound();
    return { result: await this.settle(p.id) };
  }

  // ---- Changing plan ---------------------------------------------------------------------------------

  /**
   * Upgrades start after payment of the prorated difference; downgrades (and a change of billing
   * interval) wait for the end of the paid period, and are refused now if the company's current use
   * would not fit. A lapsed company can switch plan and gets a fresh invoice. No data is removed.
   */
  async changePlan(s: TenantScope, input: { planId: string; interval: Interval }) {
    return withDb(this.db, { tenantId: s.tenantId, userId: s.userId }, async (tx) => {
      const sub = await tx.subscription.findUnique({
        where: { tenantId: s.tenantId },
        include: { plan: true },
      });
      if (!sub) throw AppError.conflict('This company has no subscription yet');
      const plan = await tx.plan.findUnique({ where: { id: input.planId } });
      if (!plan || plan.status !== 'ACTIVE' || !plan.visible)
        throw AppError.validation('That plan is not available');
      if (plan.currency !== sub.currency)
        throw AppError.validation('That plan uses a different currency');
      const price = await currentPrice(tx, plan.id, input.interval);
      if (!price) throw AppError.validation('That plan has no price for this billing interval');
      const usage = await usageOf(tx, s.tenantId);
      const over = [
        usage.users > plan.maxUsers && `${usage.users} users (limit ${plan.maxUsers})`,
        usage.locations > plan.maxLocations &&
          `${usage.locations} terminals (limit ${plan.maxLocations})`,
        usage.vehicles > plan.maxVehicles &&
          `${usage.vehicles} vehicles (limit ${plan.maxVehicles})`,
      ].filter(Boolean);
      const lostFeatures = sub.plan.features.filter((f) => !plan.features.includes(f));
      const status = effectiveStatus(sub);
      const now = new Date();
      const same = plan.id === sub.planId && input.interval === sub.interval;
      if (same) throw AppError.conflict('You are already on this plan');
      const history = (event: string, note?: string) =>
        tx.subscriptionHistory.create({
          data: {
            tenantId: s.tenantId,
            event,
            fromPlanId: sub.planId,
            toPlanId: plan.id,
            fromStatus: sub.status,
            toStatus: sub.status,
            actorUserId: s.userId,
            note: note ?? null,
          },
        });

      if (status === 'TRIALING') {
        if (over.length)
          throw AppError.conflict(`Your current use does not fit that plan: ${over.join(', ')}.`);
        await tx.subscription.update({
          where: { tenantId: s.tenantId },
          data: { planId: plan.id, interval: input.interval, priceMinor: price.amountMinor },
        });
        await history('trial_plan_changed');
        return { applied: 'now' as const, invoiceId: null };
      }
      if (
        status === 'EXPIRED' ||
        status === 'PAST_DUE' ||
        status === 'SUSPENDED' ||
        status === 'CANCELLED'
      ) {
        if (over.length)
          throw AppError.conflict(`Your current use does not fit that plan: ${over.join(', ')}.`);
        await tx.subscriptionInvoice.updateMany({
          where: { tenantId: s.tenantId, status: 'OPEN' },
          data: { status: 'VOID' },
        });
        const inv = await tx.subscriptionInvoice.create({
          data: {
            tenantId: s.tenantId,
            planId: plan.id,
            number: invoiceNumber(),
            kind: 'RENEWAL',
            interval: input.interval,
            periodStart: now,
            periodEnd: addInterval(now, input.interval),
            amountMinor: price.amountMinor,
            currency: plan.currency,
            dueAt: now,
          },
        });
        await history('lapsed_plan_chosen');
        return { applied: 'after_payment' as const, invoiceId: inv.id };
      }
      // ACTIVE
      const end = sub.currentPeriodEnd!;
      const start = sub.currentPeriodStart ?? now;
      const isUpgrade = input.interval === sub.interval && price.amountMinor > sub.priceMinor;
      if (isUpgrade) {
        const remaining = Math.max(
          0,
          Math.min(
            1,
            (end.getTime() - now.getTime()) / Math.max(1, end.getTime() - start.getTime()),
          ),
        );
        const due = Math.ceil((price.amountMinor - sub.priceMinor) * remaining);
        await tx.subscriptionInvoice.updateMany({
          where: { tenantId: s.tenantId, kind: 'UPGRADE', status: 'OPEN' },
          data: { status: 'VOID' },
        });
        const inv = await tx.subscriptionInvoice.create({
          data: {
            tenantId: s.tenantId,
            planId: plan.id,
            number: invoiceNumber(),
            kind: 'UPGRADE',
            interval: sub.interval,
            periodStart: now,
            periodEnd: end,
            amountMinor: due,
            currency: plan.currency,
            dueAt: new Date(now.getTime() + 3 * DAY),
          },
        });
        await history('upgrade_requested', `prorated ${due}`);
        return { applied: 'after_payment' as const, invoiceId: inv.id, proratedMinor: due };
      }
      if (over.length)
        throw AppError.conflict(
          `Your current use does not fit that plan: ${over.join(', ')}. Reduce it first.`,
        );
      await tx.subscription.update({
        where: { tenantId: s.tenantId },
        data: { scheduledPlanId: plan.id, scheduledInterval: input.interval },
      });
      await history(
        'change_scheduled',
        lostFeatures.length ? `loses ${lostFeatures.join(', ')}` : undefined,
      );
      return {
        applied: 'at_period_end' as const,
        invoiceId: null,
        effectiveAt: end.toISOString(),
        lostFeatures,
      };
    });
  }

  // ---- Platform: assign a plan to an existing company ---------------------------------------------------

  async assign(
    actor: string,
    tenantId: string,
    input: { planId: string; interval: Interval },
    requestId?: string,
  ) {
    return withDb(this.db, { platform: true, userId: actor }, async (tx) => {
      if (!(await tx.tenant.findUnique({ where: { id: tenantId }, select: { id: true } })))
        throw AppError.notFound();
      const sub = await startSubscription(tx, {
        tenantId,
        planId: input.planId,
        interval: input.interval,
        actorUserId: actor,
      });
      await writeAudit(tx, {
        action: 'platform.subscription_assigned',
        outcome: 'SUCCESS',
        tenantId,
        actorUserId: actor,
        targetType: 'subscription',
        targetId: tenantId,
        requestId,
        summary: { planId: input.planId },
      });
      return { status: sub?.status ?? null };
    });
  }

  // ---- Scheduled work: safe to run any number of times ----------------------------------------------------

  /** Expires trials, issues renewal invoices, marks overdue subscriptions. Idempotent. */
  async sweep(now = new Date()) {
    const out = { expired: 0, invoiced: 0, pastDue: 0, switched: 0 };
    // 1. Trials that ended without a payment.
    const trials = await withDb(this.db, { platform: true }, (tx) =>
      tx.subscription.findMany({
        where: { status: 'TRIALING', trialEndsAt: { lte: now } },
        take: 200,
      }),
    );
    for (const sub of trials) {
      const ok = await withDb(this.db, { platform: true }, async (tx) => {
        const res = await tx.subscription.updateMany({
          where: { tenantId: sub.tenantId, status: 'TRIALING' },
          data: { status: 'EXPIRED' },
        });
        if (res.count !== 1) return false;
        const price = await currentPrice(tx, sub.planId, sub.interval, now);
        const start = sub.trialEndsAt ?? now;
        await tx.subscriptionInvoice.createMany({
          data: [
            {
              tenantId: sub.tenantId,
              planId: sub.planId,
              number: invoiceNumber(),
              kind: 'TRIAL_END',
              interval: sub.interval,
              periodStart: start,
              periodEnd: addInterval(start, sub.interval),
              amountMinor: price?.amountMinor ?? sub.priceMinor,
              currency: sub.currency,
              dueAt: now,
            },
          ],
          skipDuplicates: true,
        });
        await tx.subscriptionHistory.create({
          data: {
            tenantId: sub.tenantId,
            event: 'trial_expired',
            fromStatus: 'TRIALING',
            toStatus: 'EXPIRED',
          },
        });
        return true;
      });
      if (ok) {
        out.expired += 1;
        await this.notify(
          sub.tenantId,
          'Your free trial has ended',
          'Your trial has ended. Sign in and open Billing to pay and continue using NTS Transport. Your data is safe.',
        );
      }
    }
    // 2. Renewal invoices for paid periods that are about to end (and scheduled plan switches).
    const renewing = await withDb(this.db, { platform: true }, (tx) =>
      tx.subscription.findMany({
        where: {
          status: 'ACTIVE',
          currentPeriodEnd: { lte: new Date(now.getTime() + INVOICE_LEAD_DAYS * DAY) },
        },
        take: 200,
      }),
    );
    for (const sub of renewing) {
      const created = await withDb(this.db, { platform: true }, async (tx) => {
        const planId = sub.scheduledPlanId ?? sub.planId;
        const interval = sub.scheduledInterval ?? sub.interval;
        const price = await currentPrice(tx, planId, interval, now);
        const plan = await tx.plan.findUnique({
          where: { id: planId },
          select: { currency: true },
        });
        const start = sub.currentPeriodEnd!;
        const res = await tx.subscriptionInvoice.createMany({
          data: [
            {
              tenantId: sub.tenantId,
              planId,
              number: invoiceNumber(),
              kind: 'RENEWAL',
              interval,
              periodStart: start,
              periodEnd: addInterval(start, interval),
              amountMinor: price?.amountMinor ?? sub.priceMinor,
              currency: plan?.currency ?? sub.currency,
              dueAt: start,
            },
          ],
          skipDuplicates: true,
        });
        return res.count === 1;
      });
      if (created) {
        out.invoiced += 1;
        await this.notify(
          sub.tenantId,
          'Your subscription renewal invoice',
          'Your renewal invoice is ready. Open Billing to pay before the due date so your service is not interrupted.',
        );
      }
    }
    // 3. Paid periods that ended without payment.
    const overdue = await withDb(this.db, { platform: true }, (tx) =>
      tx.subscription.findMany({
        where: { status: 'ACTIVE', currentPeriodEnd: { lte: now } },
        take: 200,
      }),
    );
    for (const sub of overdue) {
      const ok = await withDb(this.db, { platform: true }, async (tx) => {
        const res = await tx.subscription.updateMany({
          where: { tenantId: sub.tenantId, status: 'ACTIVE', currentPeriodEnd: { lte: now } },
          data: { status: 'PAST_DUE' },
        });
        if (res.count !== 1) return false;
        await tx.subscriptionHistory.create({
          data: {
            tenantId: sub.tenantId,
            event: 'payment_overdue',
            fromStatus: 'ACTIVE',
            toStatus: 'PAST_DUE',
          },
        });
        return true;
      });
      if (ok) {
        out.pastDue += 1;
        await this.notify(
          sub.tenantId,
          'Subscription payment overdue',
          'Your subscription payment is overdue and access has been paused. Open Billing to pay and resume. Your data is safe.',
        );
      }
    }
    // 4. Reconcile payments whose webhook never arrived.
    if (this.opts.platformMonime) {
      const stale = await withDb(this.db, { platform: true }, (tx) =>
        tx.subscriptionPayment.findMany({
          where: {
            status: 'PENDING',
            providerSessionId: { not: null },
            createdAt: { lt: new Date(now.getTime() - 5 * 60_000) },
          },
          select: { id: true },
          take: 50,
        }),
      );
      for (const p of stale) await this.settle(p.id).catch(() => undefined);
    }
    return out;
  }
}
