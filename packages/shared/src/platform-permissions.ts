/**
 * What each platform role may do. Routes ask for a permission, never for a role name, so a duty can
 * be moved between roles in one place. SUPER_ADMIN holds every permission.
 */
export type PlatformRoleName = 'SUPER_ADMIN' | 'OPERATIONS' | 'FINANCE' | 'SUPPORT' | 'SECURITY_AUDIT';

export const PLATFORM_PERMISSIONS = {
  'plans.read': ['OPERATIONS', 'FINANCE', 'SUPPORT'],
  'plans.manage': ['OPERATIONS'],
  'subscriptions.assign': ['OPERATIONS'],
  'payments.read': ['OPERATIONS', 'FINANCE', 'SUPPORT'],
  'finance.manage': ['FINANCE'],
  'analytics.read': ['OPERATIONS', 'FINANCE', 'SUPPORT'],
  'data.read': ['OPERATIONS', 'SECURITY_AUDIT'],
  'data.export': ['SECURITY_AUDIT'],
} as const satisfies Record<string, readonly PlatformRoleName[]>;

export type PlatformPermission = keyof typeof PLATFORM_PERMISSIONS;

/** Roles that hold a permission (super administrators always do). */
export function rolesWith(p: PlatformPermission): PlatformRoleName[] {
  return ['SUPER_ADMIN', ...PLATFORM_PERMISSIONS[p]];
}
export function platformCan(roles: Iterable<string>, p: PlatformPermission): boolean {
  const have = new Set(roles);
  return rolesWith(p).some((r) => have.has(r));
}
