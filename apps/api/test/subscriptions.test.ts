import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withDb, type Db } from '../src/platform/db.js';
import {
  createDb,
  createTenantWithOwner,
  enrollMfa,
  loginClient,
  makeApp,
  newClient,
  TEST_DB_URL,
  uniq,
} from './helpers.js';

describe.skipIf(!TEST_DB_URL)('plans, subscriptions, limits and platform money (database)', () => {
  let db: Db;
  let ctx: ReturnType<typeof makeApp>;

  beforeAll(() => {
    db = createDb(TEST_DB_URL as string);
    ctx = makeApp(db);
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  async function platformUser(
    role: 'SUPER_ADMIN' | 'OPERATIONS' | 'FINANCE' | 'SUPPORT' | 'SECURITY_AUDIT',
  ) {
    const c = await newClient(ctx.app, db, `plat-${role.toLowerCase()}`);
    await enrollMfa(c);
    await db.platformRoleAssignment.create({ data: { userId: c.userId, role } });
    return c;
  }
  async function company(label: string) {
    const t = await createTenantWithOwner(db, label);
    const owner = await loginClient(ctx.app, db, t.email, t.password);
    return { tenantId: t.tenant.id, owner };
  }
  const planBody = (over: Record<string, unknown> = {}) => ({
    code: uniq('p').toLowerCase(),
    name: 'Test plan',
    currency: 'SLE',
    maxUsers: 5,
    maxLocations: 3,
    maxVehicles: 1,
    trialDays: 14,
    features: [],
    monthlyMinor: 100_000,
    annualMinor: 1_000_000,
    ...over,
  });
  async function makePlan(ops: Awaited<ReturnType<typeof platformUser>>, over = {}) {
    const res = await ops.call('post', '/platform/plans').send(planBody(over)).expect(201);
    return res.body.id as string;
  }
  async function assign(
    ops: Awaited<ReturnType<typeof platformUser>>,
    tenantId: string,
    planId: string,
  ) {
    return ops
      .call('post', `/platform/tenants/${tenantId}/subscription`)
      .send({ planId, interval: 'MONTHLY' });
  }
  const vehicle = (n: number) => ({
    registration: `SL-${n}-${Date.now().toString(36).slice(-4)}`,
    type: 'BUS',
    seatingCapacity: 30,
  });

  it('keeps plan management and money to the roles that hold those duties', async () => {
    const support = await platformUser('SUPPORT');
    await support.call('post', '/platform/plans').send(planBody()).expect(403);
    await support.call('get', '/platform/plans').expect(200);
    const ops = await platformUser('OPERATIONS');
    await ops.call('get', '/platform/finance/summary').expect(403);
    const finance = await platformUser('FINANCE');
    await finance.call('post', '/platform/plans').send(planBody()).expect(403);
  });

  it('records every price as a new version and never rewrites the old one', async () => {
    const ops = await platformUser('OPERATIONS');
    const id = await makePlan(ops);
    await ops
      .call('post', `/platform/plans/${id}/prices`)
      .send({
        interval: 'MONTHLY',
        amountMinor: 80_000,
        reason: 'Launch discount',
        confirmAffected: true,
      })
      .expect(201);
    const detail = await ops.call('get', `/platform/plans/${id}`).expect(200);
    const monthly = detail.body.prices.filter(
      (p: { interval: string }) => p.interval === 'MONTHLY',
    );
    expect(monthly.length).toBe(2);
    expect(
      monthly
        .map((p: { amountMinor: number }) => p.amountMinor)
        .sort((a: number, b: number) => a - b),
    ).toEqual([80_000, 100_000]);
  });

  it('deletes an unused plan but protects one with subscribers (archive instead)', async () => {
    const ops = await platformUser('OPERATIONS');
    const unused = await makePlan(ops);
    await ops.call('delete', `/platform/plans/${unused}`).expect(204);

    const used = await makePlan(ops);
    const { tenantId } = await company('used-plan');
    await assign(ops, tenantId, used).then((r) => expect(r.status).toBeLessThan(300));
    const impact = await ops.call('get', `/platform/plans/${used}/deletion-impact`).expect(200);
    expect(impact.body.deletable).toBe(false);
    await ops.call('delete', `/platform/plans/${used}`).expect(409);
    await ops
      .call('post', `/platform/plans/${used}/status`)
      .send({ status: 'ARCHIVED' })
      .expect(200);
  });

  it('starts a trial on assignment, refuses a second subscription, and enforces plan limits', async () => {
    const ops = await platformUser('OPERATIONS');
    const planId = await makePlan(ops, { maxVehicles: 1 });
    const { tenantId, owner } = await company('limits');
    await assign(ops, tenantId, planId).then((r) => expect(r.status).toBeLessThan(300));
    await assign(ops, tenantId, planId).then((r) => expect(r.status).toBeGreaterThanOrEqual(400));

    const billing = await owner.call('get', `/tenants/${tenantId}/billing`).expect(200);
    expect(billing.body.subscription.status).toBe('TRIALING');

    await owner.call('post', `/tenants/${tenantId}/vehicles`).send(vehicle(1)).expect(201);
    const over = await owner
      .call('post', `/tenants/${tenantId}/vehicles`)
      .send(vehicle(2))
      .expect(409);
    expect(over.body.error?.code ?? over.body.code).toBe('PLAN_LIMIT_REACHED');
  });

  it('pauses a lapsed company (402) but keeps billing open so it can pay', async () => {
    const ops = await platformUser('OPERATIONS');
    const planId = await makePlan(ops);
    const { tenantId, owner } = await company('lapsed');
    await assign(ops, tenantId, planId);
    await withDb(db, { platform: true }, (tx) =>
      tx.subscription.update({
        where: { tenantId },
        data: { status: 'EXPIRED', trialEndsAt: new Date(Date.now() - 86_400_000) },
      }),
    );
    const res = await owner.call('get', `/tenants/${tenantId}/vehicles`).expect(402);
    expect(res.body.error?.code ?? res.body.code).toBe('SUBSCRIPTION_REQUIRED');
    const billing = await owner.call('get', `/tenants/${tenantId}/billing`).expect(200);
    expect(billing.body.subscription.blocked).toBe(true);
  });

  it('keeps one company out of another company’s billing and funds', async () => {
    const a = await company('iso-a');
    const b = await company('iso-b');
    const res = await b.owner.call('get', `/tenants/${a.tenantId}/billing`);
    expect([403, 404]).toContain(res.status);
    const funds = await b.owner.call('get', `/tenants/${a.tenantId}/funds`);
    expect([403, 404]).toContain(funds.status);
  });

  it('refuses a withdrawal larger than the balance and needs an idempotency key', async () => {
    const finance = await platformUser('FINANCE');
    const body = {
      amountMinor: 5_000_000,
      currency: 'SLE',
      destination: {
        type: 'MOBILE_MONEY',
        accountName: 'Test Account',
        accountNumber: '076123456',
      },
    };
    await finance.call('post', '/platform/finance/withdrawals').send(body).expect(400);
    const res = await finance
      .call('post', '/platform/finance/withdrawals')
      .set('idempotency-key', randomUUID())
      .send(body);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it('lets only a security auditor export a company’s data, without secrets', async () => {
    const { tenantId } = await company('export');
    const ops = await platformUser('OPERATIONS');
    await ops.call('get', '/platform/data/overview').expect(200);
    await ops.call('get', `/platform/data/tenants/${tenantId}/export`).expect(403);
    const audit = await platformUser('SECURITY_AUDIT');
    const res = await audit.call('get', `/platform/data/tenants/${tenantId}/export`).expect(200);
    expect(res.body.company.id).toBe(tenantId);
    expect(Object.keys(res.body.tables).length).toBeGreaterThan(0);
    expect(JSON.stringify(res.body)).not.toMatch(/password_hash|passwordHash/i);
  });
});
