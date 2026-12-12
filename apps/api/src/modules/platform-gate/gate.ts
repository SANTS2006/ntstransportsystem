import { createHash, createHmac, randomInt } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { withDb, type Db } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';

/**
 * The secret address prefix of the platform administration area.
 *
 * It is an extra barrier in front of the normal sign-in, never a replacement for it: holding the
 * secret proves nothing about who you are. The secret is 32 random letters and digits, made here
 * (never in the browser), kept only as a hash, short-lived until first use, bound to the one
 * administrator who uses it, and revoked when they sign out.
 */
export const GATE_HEADER = 'x-platform-gate';
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export const GATE_PATTERN = /^[A-Za-z0-9]{32}$/;
/** Unused secrets that may exist at once. The oldest are revoked beyond this, so the table stays small. */
const MAX_UNUSED = 50;

export interface GateOptions {
  /** Minutes an unused secret stays valid. */
  ttlMinutes: number;
  /** Hours a secret stays valid once an administrator has signed in with it. */
  sessionHours: number;
  /** Key for hashing requester addresses. */
  key: string;
}

/** 32 characters from a cryptographically secure source, without modulo bias. */
export function makeSecret(): string {
  for (;;) {
    let s = '';
    for (let i = 0; i < 32; i += 1) s += ALPHABET[randomInt(ALPHABET.length)];
    // Always holds a capital letter (all but one in 10^7 do anyway), so it can never be mistaken for
    // a company web address, which is lower case.
    if (/[A-Z]/.test(s)) return s;
  }
}
export const hashSecret = (secret: string) => createHash('sha256').update(secret).digest('hex');

export class PlatformGateService {
  constructor(
    private readonly db: Db,
    private readonly opts: GateOptions,
  ) {}

  private issuerOf(ip: string) {
    return createHmac('sha256', this.opts.key).update(ip).digest('hex');
  }

  /** Makes a new secret. Serialised, so concurrent requests cannot leave the table inconsistent. */
  async issue(ip: string): Promise<{ secret: string; expiresAt: Date }> {
    const secret = makeSecret();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.opts.ttlMinutes * 60_000);
    const issuer = this.issuerOf(ip);
    await withDb(this.db, {}, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('platform_gate'))`;
      // This requester's earlier unused secrets are replaced. Secrets already used to sign in are
      // left alone, so a stranger cannot cut a signed-in administrator off by clicking five times.
      await tx.platformGate.updateMany({
        where: { issuerHash: issuer, boundUserId: null, revokedAt: null },
        data: { revokedAt: now, revokedReason: 'replaced' },
      });
      const unused = await tx.platformGate.findMany({
        where: { boundUserId: null, revokedAt: null, expiresAt: { gt: now } },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
      const extra = unused.length - (MAX_UNUSED - 1);
      if (extra > 0) {
        await tx.platformGate.updateMany({
          where: { id: { in: unused.slice(0, extra).map((g) => g.id) } },
          data: { revokedAt: now, revokedReason: 'capacity' },
        });
      }
      await tx.platformGate.deleteMany({
        where: {
          OR: [
            { expiresAt: { lt: new Date(now.getTime() - 7 * 86_400_000) } },
            { revokedAt: { lt: new Date(now.getTime() - 7 * 86_400_000) } },
          ],
        },
      });
      await tx.platformGate.create({
        data: { secretHash: hashSecret(secret), issuerHash: issuer, expiresAt },
      });
    });
    return { secret, expiresAt };
  }

  /** The live gate for this secret, or null (unknown, malformed, expired or revoked: never told apart). */
  async find(secret: string | undefined) {
    if (!secret || !GATE_PATTERN.test(secret)) return null;
    const g = await this.db.platformGate.findUnique({ where: { secretHash: hashSecret(secret) } });
    if (!g || g.revokedAt || g.expiresAt <= new Date()) return null;
    return g;
  }

  /**
   * Called once the administrator is known: the secret becomes theirs alone and now lasts for the
   * session. Any other secret they held is revoked.
   */
  async bind(gateId: string, userId: string): Promise<boolean> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.opts.sessionHours * 3_600_000);
    return withDb(this.db, {}, async (tx) => {
      const claimed = await tx.platformGate.updateMany({
        where: { id: gateId, boundUserId: null, revokedAt: null },
        data: { boundUserId: userId, boundAt: now, expiresAt },
      });
      if (claimed.count === 1) {
        await tx.platformGate.updateMany({
          where: { boundUserId: userId, revokedAt: null, id: { not: gateId } },
          data: { revokedAt: now, revokedReason: 'superseded' },
        });
        return true;
      }
      const g = await tx.platformGate.findUnique({ where: { id: gateId } });
      return g?.boundUserId === userId && !g.revokedAt;
    });
  }

  /** Sign-out: the secret that was used and every secret this administrator holds stop working. */
  async revokeOnLogout(secret: string | undefined, userId: string | undefined): Promise<void> {
    const now = new Date();
    const or: { secretHash?: string; boundUserId?: string }[] = [];
    if (secret && GATE_PATTERN.test(secret)) or.push({ secretHash: hashSecret(secret) });
    if (userId) or.push({ boundUserId: userId });
    if (or.length === 0) return;
    await this.db.platformGate.updateMany({
      where: { revokedAt: null, OR: or },
      data: { revokedAt: now, revokedReason: 'logout' },
    });
  }
}

declare module 'express-serve-static-core' {
  interface Request {
    gate?: { id: string };
  }
}

const headerOf = (req: Request) => {
  const v = req.header(GATE_HEADER);
  return v && v.length <= 64 ? v : undefined;
};

/** In front of every /platform API route: no live secret, no answer (the same 404 as anywhere else). */
export function platformGate(gates: PlatformGateService): RequestHandler {
  return async (req, _res, next) => {
    try {
      const g = await gates.find(headerOf(req));
      if (!g) return next(AppError.notFound());
      req.gate = { id: g.id };
      next();
    } catch (e) {
      next(e);
    }
  };
}

/** Sign-out revokes the secret the request carried, and the administrator's others. */
export function gateLogout(gates: PlatformGateService): RequestHandler {
  return async (req, _res, next) => {
    try {
      await gates.revokeOnLogout(headerOf(req), req.auth?.userId);
      next();
    } catch (e) {
      next(e);
    }
  };
}

/** For the platform guard: a secret may only be used by the administrator who first used it. */
export async function gateAllows(gates: PlatformGateService, req: Request, userId: string) {
  return req.gate ? gates.bind(req.gate.id, userId) : false;
}

let active: PlatformGateService | null = null;
/** The running service, so the platform guard (used by many routers) can enforce it without new parameters. */
export const registerGates = (g: PlatformGateService) => {
  active = g;
};
export const gatesInUse = () => active;
