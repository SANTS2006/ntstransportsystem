import { withDb, type Db } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';
import { writeAudit } from '../audit/audit.js';
import type { Mailer } from '../notifications/mailer.js';

export interface FeedbackInput {
  /** The company whose website it came from; absent for the platform's own website. */
  companySlug?: string | undefined;
  rating: number;
  message: string;
  name?: string | undefined;
  email?: string | undefined;
}

const dto = (r: {
  id: string;
  rating: number;
  message: string;
  name: string | null;
  email: string | null;
  status: string;
  createdAt: Date;
  tenant?: { name: string } | null;
}) => ({
  id: r.id,
  rating: r.rating,
  message: r.message,
  name: r.name,
  email: r.email,
  status: r.status,
  createdAt: r.createdAt.toISOString(),
  company: r.tenant?.name ?? null,
});

/**
 * Feedback from website visitors. Feedback from the platform website goes to the platform
 * administrators; feedback from a company's website goes to the platform administrators and to
 * that company's administrators. It is stored once and each side reads it on its own page.
 */
export class FeedbackService {
  constructor(
    private readonly db: Db,
    private readonly mailer: Mailer | undefined,
    private readonly inbox: string | undefined,
  ) {}

  async create(input: FeedbackInput): Promise<void> {
    const found = await withDb(this.db, { platform: true }, async (tx) => {
      const tenant = input.companySlug
        ? await tx.tenant.findFirst({
            where: { slug: input.companySlug, status: 'ACTIVE' },
            select: { id: true, name: true },
          })
        : null;
      if (input.companySlug && !tenant) throw AppError.notFound('Company not found');
      await tx.feedback.createMany({
        data: [
          {
            tenantId: tenant?.id ?? null,
            rating: input.rating,
            message: input.message,
            name: input.name ?? null,
            email: input.email ?? null,
          },
        ],
      });
      const admins = tenant
        ? await tx.membership.findMany({
            where: {
              tenantId: tenant.id,
              status: 'ACTIVE',
              role: { permissions: { some: { permission: 'support.manage' } } },
            },
            select: { user: { select: { email: true } } },
            take: 10,
          })
        : [];
      return { tenant, admins };
    });
    if (!this.mailer) return;
    const from = found.tenant ? `the ${found.tenant.name} website` : 'the NTS Transport website';
    const message = [
      `New feedback from ${from}`,
      '',
      `Rating: ${input.rating} of 5`,
      input.name ? `Name: ${input.name}` : '',
      input.email ? `Email: ${input.email}` : '',
      '',
      input.message,
    ]
      .filter((l, i, a) => l !== '' || a[i - 1] !== '')
      .join('\n');
    const to = new Set<string>();
    if (this.inbox) to.add(this.inbox);
    for (const a of found.admins) if (a.user.email) to.add(a.user.email);
    for (const address of to) {
      try {
        await this.mailer.send({
          to: address,
          template: 'platform-message',
          data: { subject: `New feedback (${input.rating}/5)`, message },
        });
      } catch {
        // Saved already; a failed notice must not lose it.
      }
    }
  }

  async listForPlatform(
    scope: 'platform' | 'companies' | undefined,
    status: 'NEW' | 'HANDLED' | undefined,
    page: { limit: number; offset: number },
  ) {
    const rows = await withDb(this.db, { platform: true }, (tx) =>
      tx.feedback.findMany({
        where: {
          ...(status ? { status } : {}),
          ...(scope === 'platform'
            ? { tenantId: null }
            : scope === 'companies'
              ? { tenantId: { not: null } }
              : {}),
        },
        include: { tenant: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        take: page.limit,
        skip: page.offset,
      }),
    );
    return rows.map(dto);
  }

  async listForTenant(
    tenantId: string,
    userId: string,
    status: 'NEW' | 'HANDLED' | undefined,
    page: { limit: number; offset: number },
  ) {
    const rows = await withDb(this.db, { tenantId, userId }, (tx) =>
      tx.feedback.findMany({
        where: { tenantId, ...(status ? { status } : {}) },
        orderBy: { createdAt: 'desc' },
        take: page.limit,
        skip: page.offset,
      }),
    );
    return rows.map(dto);
  }

  /** Marks feedback handled (or open again). A company can only touch its own. */
  async setHandled(
    actorUserId: string,
    id: string,
    handled: boolean,
    tenantId: string | null,
    requestId?: string,
  ) {
    const ctx = tenantId
      ? { tenantId, userId: actorUserId }
      : { platform: true, userId: actorUserId };
    await withDb(this.db, ctx, async (tx) => {
      const res = await tx.feedback.updateMany({
        where: { id, ...(tenantId ? { tenantId } : {}) },
        data: handled
          ? { status: 'HANDLED', handledBy: actorUserId, handledAt: new Date() }
          : { status: 'NEW', handledBy: null, handledAt: null },
      });
      if (res.count !== 1) throw AppError.notFound();
      await writeAudit(tx, {
        action: handled ? 'feedback.handled' : 'feedback.reopened',
        outcome: 'SUCCESS',
        tenantId,
        actorUserId,
        targetType: 'feedback',
        targetId: id,
        requestId,
      });
    });
  }
}
