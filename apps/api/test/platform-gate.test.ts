import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashSecret } from '../src/modules/platform-gate/gate.js';
import type { Db } from '../src/platform/db.js';
import {
  createDb,
  createTenantWithOwner,
  enrollMfa,
  loginClient,
  makeApp,
  newClient,
  TEST_DB_URL,
} from './helpers.js';

describe.skipIf(!TEST_DB_URL)('platform admin secret address (database)', () => {
  let db: Db;
  let ctx: ReturnType<typeof makeApp>;

  beforeAll(() => {
    db = createDb(TEST_DB_URL as string);
    ctx = makeApp(db);
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  const issue = (app = ctx.app, _ip = '') =>
    request(app).post('/api/v1/platform-gate/issue').set('x-gate-activation', 'five-click');
  const check = (secret: string) =>
    request(ctx.app).get('/api/v1/platform-gate/check').set('x-platform-gate', secret);
  async function admin(role: 'SUPER_ADMIN' | 'OPERATIONS' = 'OPERATIONS') {
    const c = await newClient(ctx.app, db, `gate-${role.toLowerCase()}`);
    await enrollMfa(c);
    await db.platformRoleAssignment.create({ data: { userId: c.userId, role } });
    return c;
  }

  it('issues a 32-character alphanumeric secret and keeps only its hash', async () => {
    const res = await issue().expect(201);
    const { secret } = res.body as { secret: string };
    expect(secret).toMatch(/^[A-Za-z0-9]{32}$/);
    const row = await db.platformGate.findUnique({ where: { secretHash: hashSecret(secret) } });
    expect(row).not.toBeNull();
    expect(JSON.stringify(row)).not.toContain(secret);
    await check(secret).expect(204);
  });

  it('answers only the website gesture, and never gives two people the same secret', async () => {
    await request(ctx.app).post('/api/v1/platform-gate/issue').expect(404);
    const [a, b] = await Promise.all([
      issue(ctx.app, '198.51.100.1'),
      issue(ctx.app, '198.51.100.2'),
    ]);
    expect(a.body.secret).not.toBe(b.body.secret);
  });

  it('rejects unknown, malformed, expired and revoked secrets alike with 404', async () => {
    await check('A'.repeat(32)).expect(404);
    await check('short').expect(404);
    await request(ctx.app).get('/api/v1/platform-gate/check').expect(404);
    const { secret } = (await issue(ctx.app, '198.51.100.20')).body;
    await db.platformGate.update({
      where: { secretHash: hashSecret(secret) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await check(secret).expect(404);
    const second = (await issue(ctx.app, '198.51.100.21')).body.secret as string;
    await db.platformGate.update({
      where: { secretHash: hashSecret(second) },
      data: { revokedAt: new Date() },
    });
    await check(second).expect(404);
  });

  it('a newer request from the same place replaces its own unused secret; concurrent requests stay consistent', async () => {
    const ip = '198.51.100.30';
    const results = await Promise.all(Array.from({ length: 8 }, () => issue(ctx.app, ip)));
    expect(results.every((r) => r.status === 201)).toBe(true);
    const live = await Promise.all(results.map((r) => check(r.body.secret as string)));
    expect(live.filter((r) => r.status === 204)).toHaveLength(1);
  });

  it('closes every platform API route without a live secret', async () => {
    const op = await admin();
    // A signed-in administrator, but no secret address:
    const bare = (path: string) => {
      const r = op.call('get', path);
      r.set('x-platform-gate', 'B'.repeat(32));
      return r;
    };
    for (const p of [
      '/platform/tenants',
      '/platform/plans',
      '/platform/analytics',
      '/platform/data/overview',
      '/platform/audit',
    ]) {
      await bare(p).expect(404);
    }
    await op.call('get', '/platform/plans').expect(200);
  });

  it('still needs sign-in and the platform role: the secret alone proves nothing', async () => {
    const { secret } = (await issue(ctx.app, '198.51.100.40')).body;
    await request(ctx.app).get('/api/v1/platform/plans').set('x-platform-gate', secret).expect(401);
    const t = await createTenantWithOwner(db, 'gate-tenant');
    const owner = await loginClient(ctx.app, db, t.email, t.password);
    await owner.call('get', '/platform/plans').expect(404);
    await owner.call('get', '/platform/data/overview').expect(404);
  });

  it('belongs to the first administrator who uses it', async () => {
    const a = await admin();
    const b = await admin();
    await a.call('get', '/platform/plans').expect(200);
    const res = await request(ctx.app)
      .get('/api/v1/platform/plans')
      .set('Cookie', `sid=${'x'}`)
      .set('x-platform-gate', a.gate);
    expect(res.status).toBe(401);
    // b presenting a's secret with b's own session is refused as if it did not exist.
    const stolen = b.call('get', '/platform/plans');
    stolen.set('x-platform-gate', a.gate);
    await stolen.expect(404);
  });

  it('signing out revokes the secret, so the old address is dead and a new one is needed', async () => {
    const a = await admin();
    await a.call('get', '/platform/plans').expect(200);
    await a.call('post', '/auth/logout').expect(204);
    await check(a.gate).expect(404);
    // The session is gone as well.
    await a.call('get', '/platform/plans').expect(404);
    const fresh = (await issue(ctx.app, '198.51.100.50')).body.secret as string;
    expect(fresh).not.toBe(a.gate);
    await check(fresh).expect(204);
  });

  it('limits how often secrets can be requested', async () => {
    const strict = makeApp(db, { rateLimitScale: 1 });
    const ip = '192.0.2.99';
    const codes: number[] = [];
    for (let i = 0; i < 12; i += 1) codes.push((await issue(strict.app, ip)).status);
    expect(codes.slice(0, 10).every((c) => c === 201)).toBe(true);
    expect(codes.at(-1)).toBe(429);
  });
});
