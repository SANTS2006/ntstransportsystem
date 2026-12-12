import type { Router as ExpressRouter } from 'express';
import rateLimit from 'express-rate-limit';
import type { Env } from '../../config/env.js';
import { AppError } from '../../platform/errors.js';
import { Router } from '../../platform/router.js';
import { GATE_HEADER, type PlatformGateService } from './gate.js';

/**
 * The two public doors of the platform gate. `issue` is what the website's five-click gesture calls;
 * `check` lets the web app ask whether the address it was opened on is live before it draws anything.
 */
export function gateRouter(
  gates: PlatformGateService,
  env: Pick<Env, 'RATE_LIMIT_SCALE'>,
): ExpressRouter {
  const r = Router();
  const limit = (name: string, perHour: number) =>
    rateLimit({
      windowMs: 60 * 60_000,
      limit: perHour * env.RATE_LIMIT_SCALE,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler: (_req, _res, next) =>
        next(new AppError(429, 'RATE_LIMITED', 'Too many attempts. Try again later.')),
      // A distinct bucket per door.
      keyGenerator: (req) => `${name}:${req.ip ?? 'unknown'}`,
      validate: { keyGeneratorIpFallback: false, xForwardedForHeader: false },
    });

  r.post('/platform-gate/issue', limit('issue', 10), async (req, res) => {
    // Only the website's own gesture sends this; a stray form post or cross-site request cannot.
    if (
      req.header('x-gate-activation') !== 'five-click' ||
      req.header('sec-fetch-site') === 'cross-site'
    )
      throw AppError.notFound();
    const { secret, expiresAt } = await gates.issue(req.ip ?? 'unknown');
    res.status(201).json({ secret, expiresAt });
  });

  r.get('/platform-gate/check', limit('check', 600), async (req, res) => {
    const g = await gates.find(req.header(GATE_HEADER));
    if (!g) throw AppError.notFound();
    res.status(204).end();
  });
  return r;
}
