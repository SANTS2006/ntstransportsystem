import { describe, expect, it } from 'vitest';
import { GATE_PATTERN, hashSecret, makeSecret } from './gate.js';

describe('platform gate secret', () => {
  it('is exactly 32 letters and digits, with a capital letter', () => {
    for (let i = 0; i < 500; i += 1) {
      const s = makeSecret();
      expect(s).toHaveLength(32);
      expect(s).toMatch(GATE_PATTERN);
      expect(s).toMatch(/[A-Z]/);
    }
  });
  it('is never repeated', () => {
    const seen = new Set(Array.from({ length: 5000 }, makeSecret));
    expect(seen.size).toBe(5000);
  });
  it('draws every character of the alphabet about equally (no modulo bias, no pattern)', () => {
    const counts = new Map<string, number>();
    const n = 3000;
    for (let i = 0; i < n; i += 1)
      for (const c of makeSecret()) counts.set(c, (counts.get(c) ?? 0) + 1);
    expect(counts.size).toBe(62);
    const expected = (n * 32) / 62;
    for (const v of counts.values()) expect(Math.abs(v - expected) / expected).toBeLessThan(0.15);
  });
  it('is stored as a hash that is not the secret', () => {
    const s = makeSecret();
    expect(hashSecret(s)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashSecret(s)).not.toContain(s);
    expect(hashSecret(s)).toBe(hashSecret(s));
  });
});
