// 3WM SONIK - Demo track id allowlist
//
// Single source of truth for the server-defined, finite set of demo track ids
// that are permitted to use the unauthenticated demo-identity bypass in
// `src/middleware/auth.ts` and `src/middleware/csrf.ts`.
//
// This module intentionally only exposes an *exact* match helper. Matching by
// prefix (`startsWith('demo')`) or substring (`includes('/demo-')`) allows an
// attacker-controlled id such as `demo-track-999-hacker` to be granted the
// demo identity, which is the vulnerability this module closes. Both call
// sites must import `isExactDemoId` from here rather than re-implementing
// their own matching logic, so the allowlist cannot drift between files.

/**
 * The exact, finite set of track ids permitted to use the demo-identity
 * bypass. Any id not in this set MUST be treated as a normal
 * authenticated (or rejected, if unauthenticated) request.
 */
export const DEMO_TRACK_IDS: ReadonlySet<string> = new Set(['demo-track-1']);

/**
 * Returns true only when `id` is an exact match against `DEMO_TRACK_IDS`.
 * Deliberately does not perform any prefix, substring, or case-insensitive
 * matching.
 */
export function isExactDemoId(id: string | undefined): boolean {
  return !!id && DEMO_TRACK_IDS.has(id);
}
