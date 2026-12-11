import { rolesWith } from '@nts/shared';
import type { Request, Router as ExpressRouter } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import type { Env } from '../../config/env.js';
import type { Db } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import type { RateLimitStoreFactory } from '../../platform/redis.js';
import { Router } from '../../platform/router.js';
import { requireAuth } from '../authentication/session.middleware.js';
import { createDenialAuditor } from '../tenants/tenant.audit.js';
import {
  platformGuard,
  requireTenantPermission,
  tenantScope,
  uuidParam,
  type TenantScope,
} from '../tenants/tenant.guards.js';
import { pageQuery } from '../tenants/tenant.routes.js';
import { FEATURES, FEATURE_KEYS } from './entitlements.js';
import type { FinanceService } from './finance.service.js';
import type { PlanService } from './plan.service.js';
import type { SubscriptionService } from './subscription.service.js';

const trim = z.string().trim();
const minor = z.number().int().min(0).max(2_000_000_000);
const interval = z.enum(['MONTHLY', 'ANNUAL']);
const currency = z.string().regex(/^[A-Z]{3}$/);
const code = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9_-]{1,39}$/, 'Use letters, digits, - or _');

const planBody = z
  .object({
    code,
    name: trim.min(2).max(80),
    description: trim.max(500).optional(),
    currency: currency.default('SLE'),
    maxUsers: z.number().int().min(1).max(100_000),
    maxLocations: z.number().int().min(1).max(10_000),
    maxVehicles: z.number().int().min(1).max(100_000),
    trialDays: z.number().int().min(0).max(365).default(14),
    features: z
      .array(z.enum(FEATURE_KEYS as [string, ...string[]]))
      .max(20)
      .default([]),
    visible: z.boolean().default(true),
    monthlyMinor: minor,
    annualMinor: minor.optional(),
  })
  .strict();
const planPatch = z
  .object({
    code: code.optional(),
    name: trim.min(2).max(80).optional(),
    description: trim.max(500).optional(),
    maxUsers: z.number().int().min(1).max(100_000).optional(),
    maxLocations: z.number().int().min(1).max(10_000).optional(),
    maxVehicles: z.number().int().min(1).max(100_000).optional(),
    trialDays: z.number().int().min(0).max(365).optional(),
    features: z
      .array(z.enum(FEATURE_KEYS as [string, ...string[]]))
      .max(20)
      .optional(),
    visible: z.boolean().optional(),
  })
  .strict();
const priceBody = z
  .object({
    interval,
    amountMinor: minor,
    effectiveFrom: z.coerce.date().optional(),
    reason: trim.min(3).max(300),
    confirmAffected: z.boolean().optional(),
  })
  .strict();
const statusBody = z.object({ status: z.enum(['ACTIVE', 'INACTIVE', 'ARCHIVED']) }).strict();
const migrateBody = z
  .object({ toPlanId: z.uuid(), confirm: z.boolean().default(false), reason: trim.min(3).max(300) })
  .strict();
const assignBody = z.object({ planId: z.uuid(), interval: interval.default('MONTHLY') }).strict();
const changePlanBody = z.object({ planId: z.uuid(), interval }).strict();
const destination = z
  .object({
    type: z.enum(['BANK', 'MOBILE_MONEY']),
    accountName: trim.min(2).max(120),
    accountNumber: trim.min(4).max(40),
    provider: trim.max(60).optional(),
  })
  .strict();
const withdrawBody = z
  .object({
    amountMinor: z.number().int().min(1).max(2_000_000_000),
    currency: currency.default('SLE'),
    destination,
  })
  .strict();
const finishBody = z
  .object({
    outcome: z.enum(['COMPLETED', 'FAILED', 'CANCELLED']),
    externalReference: trim.min(3).max(120).optional(),
    note: trim.max(300).optional(),
  })
  .strict();
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const rangeQuery = z.object({ from: dateStr.optional(), to: dateStr.optional() });

export interface SubscriptionRouterDeps {
  db: Db;
  plans: PlanService;
  subs: SubscriptionService;
  finance: FinanceService;
  env: Pick<Env, 'RATE_LIMIT_SCALE'>;
  rateLimitStores?: RateLimitStoreFactory | undefined;
}

export function subscriptionRouter({
  db,
  plans,
  subs,
  finance,
  env,
  rateLimitStores,
}: SubscriptionRouterDeps): ExpressRouter {
  const limit = (name: string, max: number) =>
    rateLimit({
      windowMs: 60_000,
      limit: max * env.RATE_LIMIT_SCALE,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      ...(rateLimitStores ? { store: rateLimitStores(`billing:${name}`) } : {}),
      passOnStoreError: true,
      handler: (_req, _res, next) => next(new AppError(429, 'RATE_LIMITED', 'Too many requests')),
    });
  const actor = (req: Request) => {
    if (!req.platform) throw AppError.unauthenticated();
    return req.platform.userId;
  };
  const key = (req: Request) => {
    const k = req.header('idempotency-key');
    if (!k || k.length < 8 || k.length > 100)
      throw AppError.validation('Send an Idempotency-Key header');
    return k;
  };

  // Who may do what on the platform side. Finance and plan management are separate duties.
  const readGuard = platformGuard(db, rolesWith('plans.read'));
  const planGuard = platformGuard(db, rolesWith('plans.manage'));
  const paymentsGuard = platformGuard(db, rolesWith('payments.read'));
  const analyticsGuard = platformGuard(db, rolesWith('analytics.read'));
  const assignGuard = platformGuard(db, rolesWith('subscriptions.assign'));
  const financeGuard = platformGuard(db, rolesWith('finance.manage'));

  const r = Router();

  // ---- Platform: plans ------------------------------------------------------------------------------
  r.get('/platform/features', requireAuth, readGuard, (_req, res) => {
    res.json({ features: Object.entries(FEATURES).map(([k, label]) => ({ key: k, label })) });
  });
  r.get('/platform/plans', requireAuth, readGuard, async (req, res) => {
    res.json({ plans: await plans.list(req.query.archived === '1') });
  });
  r.post('/platform/plans', requireAuth, planGuard, async (req, res) => {
    res.status(201).json(await plans.create(actor(req), planBody.parse(req.body), req.id));
  });
  r.get('/platform/plans/:id', requireAuth, readGuard, async (req, res) => {
    res.json(await plans.get(uuidParam(req, 'id')));
  });
  r.patch('/platform/plans/:id', requireAuth, planGuard, async (req, res) => {
    res.json(
      await plans.update(actor(req), uuidParam(req, 'id'), planPatch.parse(req.body), req.id),
    );
  });
  r.post('/platform/plans/:id/prices', requireAuth, planGuard, async (req, res) => {
    res
      .status(201)
      .json(
        await plans.setPrice(actor(req), uuidParam(req, 'id'), priceBody.parse(req.body), req.id),
      );
  });
  r.post('/platform/plans/:id/status', requireAuth, planGuard, async (req, res) => {
    res.json(
      await plans.setStatus(
        actor(req),
        uuidParam(req, 'id'),
        statusBody.parse(req.body).status,
        req.id,
      ),
    );
  });
  r.get('/platform/plans/:id/deletion-impact', requireAuth, planGuard, async (req, res) => {
    res.json(await plans.deletionImpact(uuidParam(req, 'id')));
  });
  r.delete('/platform/plans/:id', requireAuth, planGuard, async (req, res) => {
    await plans.remove(actor(req), uuidParam(req, 'id'), req.id);
    res.status(204).end();
  });
  r.post('/platform/plans/:id/migrate', requireAuth, planGuard, async (req, res) => {
    res.json(
      await plans.migrate(actor(req), uuidParam(req, 'id'), migrateBody.parse(req.body), req.id),
    );
  });
  r.post('/platform/tenants/:id/subscription', requireAuth, assignGuard, async (req, res) => {
    res
      .status(201)
      .json(
        await subs.assign(actor(req), uuidParam(req, 'id'), assignBody.parse(req.body), req.id),
      );
  });

  // ---- Platform: money -----------------------------------------------------------------------------------
  r.get('/platform/subscription-payments', requireAuth, paymentsGuard, async (req, res) => {
    const q = z
      .object({
        status: z.enum(['PENDING', 'SUCCEEDED', 'FAILED']).optional(),
        q: trim.max(80).optional(),
        from: dateStr.optional(),
        to: dateStr.optional(),
      })
      .parse(req.query);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(
      await finance.subscriptionPayments(
        {
          status: q.status,
          q: q.q,
          from: q.from ? new Date(`${q.from}T00:00:00Z`) : undefined,
          to: q.to ? new Date(`${q.to}T23:59:59Z`) : undefined,
        },
        pageQuery(req),
      ),
    );
  });
  r.get('/platform/finance/summary', requireAuth, financeGuard, async (req, res) => {
    const cur = currency.default('SLE').parse(req.query.currency);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await finance.summary({ scope: 'PLATFORM' }, req.auth!.userId, cur));
  });
  r.get('/platform/finance/withdrawals', requireAuth, financeGuard, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      withdrawals: await finance.list({ scope: 'PLATFORM' }, req.auth!.userId, pageQuery(req)),
    });
  });
  r.post(
    '/platform/finance/withdrawals',
    requireAuth,
    financeGuard,
    limit('wd', 10),
    async (req, res) => {
      const b = withdrawBody.parse(req.body);
      res
        .status(201)
        .json(
          await finance.request(
            { scope: 'PLATFORM' },
            actor(req),
            { ...b, idempotencyKey: key(req) },
            req.id,
          ),
        );
    },
  );
  r.post(
    '/platform/finance/withdrawals/:id/finish',
    requireAuth,
    financeGuard,
    async (req, res) => {
      await finance.finish(
        { scope: 'PLATFORM' },
        actor(req),
        uuidParam(req, 'id'),
        finishBody.parse(req.body),
        req.id,
      );
      res.status(204).end();
    },
  );
  r.get('/platform/analytics', requireAuth, analyticsGuard, async (req, res) => {
    const q = rangeQuery.parse(req.query);
    const to = q.to ? new Date(`${q.to}T23:59:59Z`) : new Date();
    const from = q.from
      ? new Date(`${q.from}T00:00:00Z`)
      : new Date(to.getTime() - 29 * 86_400_000);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await finance.analytics(from, to));
  });

  // ---- The company: billing portal and business funds ---------------------------------------------------------
  const t = Router({ mergeParams: true });
  t.use(requireAuth, tenantScope(db));
  const audit = createDenialAuditor(db);
  const scope = (req: Request): TenantScope => {
    if (!req.tenant) throw AppError.unauthenticated();
    return req.tenant;
  };
  const billing = requireTenantPermission('billing.manage', audit.permissionDenied);
  const funds = requireTenantPermission('funds.manage', audit.permissionDenied);
  t.get('/billing', billing, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await subs.billing(scope(req)));
  });
  t.get('/billing/plans', billing, async (_req, res) => {
    res.json({ plans: await subs.availablePlans() });
  });
  t.post('/billing/change-plan', billing, limit('change', 10), async (req, res) => {
    res.json(await subs.changePlan(scope(req), changePlanBody.parse(req.body)));
  });
  t.post('/billing/invoices/:id/pay', billing, limit('pay', 10), async (req, res) => {
    res.json(await subs.pay(scope(req), uuidParam(req, 'id')));
  });
  t.post('/billing/payments/:id/refresh', billing, limit('refresh', 20), async (req, res) => {
    res.json(await subs.refreshPayment(scope(req), uuidParam(req, 'id')));
  });
  const tenantWho = (req: Request) => ({ scope: 'TENANT' as const, tenantId: scope(req).tenantId });
  t.get('/funds', funds, async (req, res) => {
    const cur = currency.default('SLE').parse(req.query.currency);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await finance.summary(tenantWho(req), scope(req).userId, cur));
  });
  t.get('/funds/withdrawals', funds, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      withdrawals: await finance.list(tenantWho(req), scope(req).userId, pageQuery(req)),
    });
  });
  t.post('/funds/withdrawals', funds, limit('twd', 10), async (req, res) => {
    const b = withdrawBody.parse(req.body);
    res
      .status(201)
      .json(
        await finance.request(
          tenantWho(req),
          scope(req).userId,
          { ...b, idempotencyKey: key(req) },
          req.id,
        ),
      );
  });
  t.post('/funds/withdrawals/:id/finish', funds, async (req, res) => {
    await finance.finish(
      tenantWho(req),
      scope(req).userId,
      uuidParam(req, 'id'),
      finishBody.parse(req.body),
      req.id,
    );
    res.status(204).end();
  });
  r.use('/tenants/:tenantId', t);

  // ---- Monime webhook for the platform's own space ---------------------------------------------------------------
  r.post('/webhooks/monime-platform', async (req, res) => {
    const raw = (req as Request & { rawBody?: Buffer }).rawBody;
    if (!raw) {
      res.status(401).json({ status: 'invalid_signature' });
      return;
    }
    const out = await subs.handleWebhook(raw, req.header('monime-signature'));
    res.status(out.status).json(out.body);
  });

  return r;
}

export const requestSchemas = {
  planBody,
  planPatch,
  priceBody,
  statusBody,
  migrateBody,
  assignBody,
  changePlanBody,
  withdrawBody,
  finishBody,
};
