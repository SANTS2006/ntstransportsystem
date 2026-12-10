import { describe, expect, it } from 'vitest';
import { effectiveStatus, isBlocked } from './entitlements.js';
import { addInterval } from './subscription.service.js';

const now = new Date('2026-12-10T12:00:00Z');
const day = 86_400_000;

describe('effectiveStatus', () => {
  it('counts an ended trial as expired even before the job records it', () => {
    const s = {
      status: 'TRIALING' as const,
      trialEndsAt: new Date(+now - 1000),
      currentPeriodEnd: null,
    };
    expect(effectiveStatus(s, now)).toBe('EXPIRED');
    expect(isBlocked(effectiveStatus(s, now))).toBe(true);
  });
  it('lets a trial run until its last moment', () => {
    const s = {
      status: 'TRIALING' as const,
      trialEndsAt: new Date(+now + 14 * day),
      currentPeriodEnd: null,
    };
    expect(isBlocked(effectiveStatus(s, now))).toBe(false);
  });
  it('treats an unpaid ended period as past due, and a paid one as good standing', () => {
    const base = { status: 'ACTIVE' as const, trialEndsAt: null };
    expect(effectiveStatus({ ...base, currentPeriodEnd: new Date(+now - 1) }, now)).toBe(
      'PAST_DUE',
    );
    expect(effectiveStatus({ ...base, currentPeriodEnd: new Date(+now + day) }, now)).toBe(
      'ACTIVE',
    );
  });
  it('blocks every state that is not trialling or active', () => {
    for (const status of ['PAST_DUE', 'SUSPENDED', 'EXPIRED', 'CANCELLED'] as const)
      expect(isBlocked(status)).toBe(true);
    expect(isBlocked('TRIALING')).toBe(false);
    expect(isBlocked('ACTIVE')).toBe(false);
  });
});

describe('addInterval', () => {
  it('adds a month or a year', () => {
    expect(addInterval(new Date('2026-01-15T00:00:00Z'), 'MONTHLY').toISOString()).toBe(
      '2026-02-15T00:00:00.000Z',
    );
    expect(addInterval(new Date('2026-01-15T00:00:00Z'), 'ANNUAL').toISOString()).toBe(
      '2027-01-15T00:00:00.000Z',
    );
  });
});
