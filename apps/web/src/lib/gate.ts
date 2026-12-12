/**
 * The platform administration area lives under a secret address: /<32 letters and digits>/platform/...
 * The secret is read from the address bar only, never stored, logged or kept in state. A real secret
 * always contains a capital letter, which company web addresses (lower case) never do.
 */
const m = /^\/([A-Za-z0-9]{32})(?=\/|$)/.exec(
  typeof location === 'undefined' ? '' : location.pathname,
);
const found = m?.[1] && /[A-Z]/.test(m[1]) ? m[1] : null;

/** The address prefix to give the router, or undefined when this is not the platform area. */
export const GATE_BASE = found ? `/${found}` : undefined;
export const hasGate = found !== null;

/** Headers that prove to the server which secret address this page was opened on. */
export function gateHeaders(): Record<string, string> {
  return found ? { 'x-platform-gate': found } : {};
}
