import type { Router as ExpressRouter } from 'express';
import { rolesWith } from '@nts/shared';
import { withDb, type Db, type Tx } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import { Router } from '../../platform/router.js';
import { writeAudit } from '../audit/audit.js';
import { requireAuth } from '../authentication/session.middleware.js';
import { platformGuard, uuidParam } from '../tenants/tenant.guards.js';

/** Never part of an overview or export: logins, one-time codes and queued messages. */
const SKIPPED = new Set([
  '_prisma_migrations',
  'sessions',
  'one_time_tokens',
  'phone_otps',
  'outbox_events',
]);
/** Columns that hold secrets are removed from every exported row. */
const SECRET_COLUMN = /(hash|secret|token|password|otp)/i;
const MAX_ROWS_PER_TABLE = 50_000;

/** Tables that carry a tenant_id column, read from the catalogue so new tables are covered by default. */
async function tenantTables(tx: Tx): Promise<string[]> {
  const rows = await tx.$queryRaw<{ name: string }[]>`
    SELECT table_name AS name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'tenant_id'
    ORDER BY table_name`;
  return rows.map((r) => r.name).filter((n) => !SKIPPED.has(n) && /^[a-z0-9_]+$/.test(n));
}

function strip(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([k]) => !SECRET_COLUMN.test(k)));
}

/**
 * Platform-wide data management: how much each company holds, and a read-only export of one
 * company's records. Nothing here changes or deletes data; restoring and backups live elsewhere.
 */
export function dataRouter(db: Db): ExpressRouter {
  const r = Router();
  const readGuard = platformGuard(db, rolesWith('data.read'));
  const exportGuard = platformGuard(db, rolesWith('data.export'));

  r.get('/platform/data/overview', requireAuth, readGuard, async (_req, res) => {
    const out = await withDb(db, { platform: true }, async (tx) => {
      const tenants = await tx.tenant.findMany({
        select: { id: true, name: true, slug: true, status: true },
        orderBy: { name: 'asc' },
      });
      const tables = await tenantTables(tx);
      const counts = new Map<string, Record<string, number>>();
      for (const t of tables) {
        const rows = await tx.$queryRawUnsafe<{ tenant_id: string; n: bigint }[]>(
          `SELECT tenant_id, COUNT(*) AS n FROM "${t}" GROUP BY tenant_id`,
        );
        for (const row of rows) {
          const m = counts.get(row.tenant_id) ?? {};
          m[t] = Number(row.n);
          counts.set(row.tenant_id, m);
        }
      }
      return tenants.map((t) => {
        const byTable = counts.get(t.id) ?? {};
        return { ...t, totalRecords: Object.values(byTable).reduce((a, b) => a + b, 0), byTable };
      });
    });
    res.json({ companies: out });
  });

  r.get('/platform/data/tenants/:id/export', requireAuth, exportGuard, async (req, res) => {
    if (!req.platform) throw AppError.unauthenticated();
    const id = uuidParam(req, 'id');
    const data = await withDb(db, { platform: true, userId: req.platform.userId }, async (tx) => {
      const tenant = await tx.tenant.findUnique({
        where: { id },
        select: { id: true, name: true, slug: true },
      });
      if (!tenant) throw AppError.notFound();
      const result: Record<string, unknown[]> = {};
      for (const t of await tenantTables(tx)) {
        const rows = await tx.$queryRawUnsafe<Record<string, unknown>[]>(
          `SELECT to_jsonb(x) AS j FROM "${t}" x WHERE tenant_id = $1::uuid LIMIT ${MAX_ROWS_PER_TABLE}`,
          id,
        );
        if (rows.length) result[t] = rows.map((row) => strip(row.j as Record<string, unknown>));
      }
      await writeAudit(tx, {
        action: 'platform.data_exported',
        outcome: 'SUCCESS',
        actorUserId: req.platform!.userId,
        requestId: req.id,
        summary: { tenantId: id, tables: Object.keys(result).length },
      });
      return { company: tenant, exportedAt: new Date().toISOString(), tables: result };
    });
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="company-${data.company.slug}-export.json"`,
    );
    res.json(data);
  });

  return r;
}
