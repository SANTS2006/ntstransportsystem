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
} from '../tenants/tenant.guards.js';
import { pageQuery } from '../tenants/tenant.routes.js';
import type { FeedbackService } from './feedback.service.js';

const trim = z.string().trim();
const feedbackBody = z
  .object({
    /** The company's web address name; absent for feedback about the platform website. */
    companySlug: z
      .string()
      .regex(/^[a-z0-9-]{3,40}$/)
      .optional(),
    rating: z.number().int().min(1).max(5),
    message: trim.min(5).max(3000),
    name: trim.min(2).max(120).optional(),
    email: trim.toLowerCase().pipe(z.email().max(254)).optional(),
    /** A trap for robots: people never see this field. */
    website: z.string().max(200).optional(),
  })
  .strict();
const listQuery = z.object({
  status: z.enum(['NEW', 'HANDLED']).optional(),
  scope: z.enum(['platform', 'companies']).optional(),
});
const handledBody = z.object({ handled: z.boolean() }).strict();

export interface FeedbackRouterDeps {
  db: Db;
  feedback: FeedbackService;
  env: Pick<Env, 'RATE_LIMIT_SCALE'>;
  rateLimitStores?: RateLimitStoreFactory | undefined;
}

/** Website feedback (public), the platform administrators' list, and each company's own list. */
export function feedbackRouter({
  db,
  feedback,
  env,
  rateLimitStores,
}: FeedbackRouterDeps): ExpressRouter {
  const limit = (name: string, windowMs: number, max: number) =>
    rateLimit({
      windowMs,
      limit: max * env.RATE_LIMIT_SCALE,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      ...(rateLimitStores ? { store: rateLimitStores(`feedback:${name}`) } : {}),
      passOnStoreError: true,
      handler: (_req, _res, next) =>
        next(new AppError(429, 'RATE_LIMITED', 'Too much feedback sent. Please try again later.')),
    });
  const guard = platformGuard(db, ['SUPER_ADMIN', 'OPERATIONS', 'SUPPORT']);
  const actor = (req: Request) => {
    if (!req.platform) throw AppError.unauthenticated();
    return req.platform.userId;
  };

  const r = Router();
  r.post(
    '/public/feedback',
    limit('minute', 60_000, 4),
    limit('hour', 3_600_000, 20),
    async (req, res) => {
      const b = feedbackBody.parse(req.body);
      if (b.website) {
        res.status(201).json({ ok: true }); // a robot: look like success, keep nothing
        return;
      }
      await feedback.create({
        companySlug: b.companySlug,
        rating: b.rating,
        message: b.message,
        name: b.name,
        email: b.email,
      });
      res.status(201).json({ ok: true });
    },
  );

  r.get('/platform/feedback', requireAuth, guard, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const q = listQuery.parse(req.query);
    res.json({ feedback: await feedback.listForPlatform(q.scope, q.status, pageQuery(req)) });
  });
  r.post('/platform/feedback/:id/handled', requireAuth, guard, async (req, res) => {
    await feedback.setHandled(
      actor(req),
      uuidParam(req, 'id'),
      handledBody.parse(req.body).handled,
      null,
      req.id,
    );
    res.status(204).end();
  });

  // A company's administrators (support.manage) read the feedback from their own website.
  const t = Router({ mergeParams: true });
  t.use(requireAuth, tenantScope(db));
  const audit = createDenialAuditor(db);
  const support = requireTenantPermission('support.manage', audit.permissionDenied);
  t.get('/feedback', support, async (req, res) => {
    if (!req.tenant) throw AppError.unauthenticated();
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      feedback: await feedback.listForTenant(
        req.tenant.tenantId,
        req.tenant.userId,
        listQuery.parse(req.query).status,
        pageQuery(req),
      ),
    });
  });
  t.post('/feedback/:id/handled', support, async (req, res) => {
    if (!req.tenant) throw AppError.unauthenticated();
    await feedback.setHandled(
      req.tenant.userId,
      uuidParam(req, 'id'),
      handledBody.parse(req.body).handled,
      req.tenant.tenantId,
      req.id,
    );
    res.status(204).end();
  });
  r.use('/tenants/:tenantId', t);
  return r;
}

export const requestSchemas = { feedbackBody, handledBody };
