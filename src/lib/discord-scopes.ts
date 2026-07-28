// The single definition of which Discord scopes ChartScope may ever request.
//
// This module exists because of a real bug (2026-07-28): the Worker asked for
// `identify guilds` on the member surface, while the browser-side fragment
// parser had `"identify"` hard-coded and rejected anything else. Every server
// test passed — they POST the completion straight to the Worker — and the
// browser gate intercepted the completion request, so nothing caught it. The
// result would have been: every guild member's login fails in a real browser.
//
// Both sides now read the scope vocabulary from here, so a scope can never be
// added to one side alone.

/** Basic profile. Always requested. */
export const SCOPE_IDENTIFY = "identify";

/** Guild list. Requested only when a surface gates on guild membership. */
export const SCOPE_GUILDS = "guilds";

/**
 * Every scope this application is permitted to ask for, on any surface.
 * Anything outside this set is a broadened scope and is rejected.
 */
export const KNOWN_SCOPES: ReadonlySet<string> = new Set([
  SCOPE_IDENTIFY,
  SCOPE_GUILDS,
]);

/** Splits a space-separated scope string into a sorted, de-duplicated list. */
export function scopeList(scope: string): string[] {
  return [...new Set(scope.split(" ").filter(Boolean))].sort();
}

/** Order-insensitive set comparison of two scope strings. */
export function scopesEqual(left: string, right: string): boolean {
  const a = scopeList(left);
  const b = scopeList(right);
  return a.length === b.length && a.every((scope, index) => scope === b[index]);
}

/**
 * True when every scope is one this application actually uses, `identify` is
 * present, and nothing is repeated.
 *
 * The browser uses this rather than a full equality check, because a static
 * page cannot know which scope the deployed Worker was configured to request —
 * and baking the answer into the build would just move the drift somewhere
 * else. The authoritative equality check runs in the Worker
 * (`scopesEqual(completion.scope, config.scope)` in `src/worker/auth.ts`),
 * which rejects a broadened scope BEFORE contacting Discord, and again against
 * the scopes Discord itself reports. So a scope the app never requests is
 * refused here, and a scope this deployment did not request is refused there.
 */
export function scopesAreRequestable(scope: string): boolean {
  const requested = scope.split(" ").filter(Boolean);
  return (
    requested.length > 0 &&
    requested.length === new Set(requested).size &&
    requested.includes(SCOPE_IDENTIFY) &&
    requested.every((value) => KNOWN_SCOPES.has(value))
  );
}
