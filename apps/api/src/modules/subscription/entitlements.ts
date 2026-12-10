import type { Permission } from '@nts/shared';
import type { Tx } from '../../platform/db.js';
import { AppError } from '../../platform/errors.js';

/** The parts of the system a plan can switch on or off. Only things that are really enforced. */
export const FEATURES = {
  recruitment: 'Recruitment (job postings, applications, hiring)',
  salaries: 'Salaries (structures, deductions, payslips)',
  reports: 'Finance reports and exports',
  complaints: 'Complaints and feedback desk',
} as const;
export type FeatureKey = keyof typeof FEATURES;
export const FEATURE_KEYS = Object.keys(FEATURES) as FeatureKey[];

/** Every endpoint behind one of these permissions is part of the named feature. */
export const FEATURE_OF_PERMISSION: Partial<Record<Permission, FeatureKey>> = {
  'recruitment.manage': 'recruitment',
  'salary.manage': 'salaries',
  'finance.report.read': 'reports',
  'support.manage': 'complaints',
};

/** What a company without a good-standing subscription can still do: sign in and pay. */
export const BILLING_EXEMPT: readonly Permission[] = ['billing.manage', 'tenant.profile.read'];

export type SubscriptionLike = {
  status: 'TRIALING' | 'ACTIVE' | 'PAST_DUE' | 'SUSPENDED' | 'EXPIRED' | 'CANCELLED';
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
};

export type EffectiveStatus = SubscriptionLike['status'];

/**
 * The status as of now. A trial or paid period that has run out counts as ended even before the
 * background job has recorded it, so access never depends on when the job last ran.
 */
export function effectiveStatus(sub: SubscriptionLike, now = new Date()): EffectiveStatus {
  if (sub.status === 'TRIALING' && sub.trialEndsAt && sub.trialEndsAt <= now) return 'EXPIRED';
  if (sub.status === 'ACTIVE' && sub.currentPeriodEnd && sub.currentPeriodEnd <= now)
    return 'PAST_DUE';
  return sub.status;
}

export const isBlocked = (status: EffectiveStatus) =>
  status === 'PAST_DUE' || status === 'SUSPENDED' || status === 'EXPIRED' || status === 'CANCELLED';

export type Limit = 'users' | 'locations' | 'vehicles';
const LIMIT_LABEL: Record<Limit, string> = {
  users: 'users',
  locations: 'terminals',
  vehicles: 'vehicles',
};

export async function usageOf(tx: Tx, tenantId: string) {
  const [users, locations, vehicles] = await Promise.all([
    // Every active staff member counts, administrators included.
    tx.membership.count({ where: { tenantId, status: 'ACTIVE' } }),
    tx.location.count({ where: { tenantId, kind: 'TERMINAL' } }),
    tx.vehicle.count({ where: { tenantId } }),
  ]);
  return { users, locations, vehicles };
}

/**
 * Refuses to add more than the company's plan allows. Companies with no subscription (set up before
 * plans existed) are not limited. Call inside the transaction that creates the record.
 */
export async function assertWithinLimit(tx: Tx, tenantId: string, what: Limit, adding = 1) {
  const sub = await tx.subscription.findUnique({
    where: { tenantId },
    select: { plan: { select: { maxUsers: true, maxLocations: true, maxVehicles: true } } },
  });
  if (!sub) return;
  const max =
    what === 'users'
      ? sub.plan.maxUsers
      : what === 'locations'
        ? sub.plan.maxLocations
        : sub.plan.maxVehicles;
  const used = (await usageOf(tx, tenantId))[what];
  if (used + adding > max) {
    throw new AppError(
      409,
      'PLAN_LIMIT_REACHED',
      `Your plan allows ${max} ${LIMIT_LABEL[what]} and you already have ${used}. Upgrade your plan to add more.`,
      { limit: what, used, max },
    );
  }
}
