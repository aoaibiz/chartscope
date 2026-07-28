# Threat Model

Covers the live version. The controls that used to be listed as "deferred" are
now implemented and specified in `docs/LIVE-DATA-SPEC.md`.

## Trust boundaries

- Month, week, count, search text, pasted video URLs, and API keys are all
  untrusted user input.
- Billboard HTML and YouTube JSON are untrusted external data.
- ChartScope is one member-facing surface on the shared parent domain
  `example.com`. Its cookies are `__Host-` prefixed and therefore carry no
  `Domain` attribute, so a session cannot be replayed on a sibling app on that
  parent domain. It has its own Worker name and its own D1 database.
- CSV is an exported artefact that may be opened by spreadsheet software.

## Assets

- Each person's own YouTube API key, and the comments they collect.
- Session-signing secret, vault key, OAuth transaction, ephemeral Discord
  access token, and session cookie.
- The expectation that displayed data is real and current.
- Each person's daily API quota — spending it is a real cost to them.

## Controls

### Access

- Every request enters the Worker first (`assets.run_worker_first: true`), so
  static assets cannot be served around the session gate.
- Deny-by-default: only `PUBLIC_PATHS` in `src/worker/auth.ts` is reachable
  without a session. `/api/*` is not in that set and answers JSON `401`.
- Members are admitted by Discord guild membership, checked at login against
  `/users/@me/guilds`, with a 12-hour session. The Worker also retains an
  exact-id-list gate type, which is not deployed.
- The surface is paused by default and refuses login until
  `CHARTSCOPE_MEMBER_ACCESS_MODE` is set to `open`.
- Discord OAuth uses the documented implicit grant with state, a short-lived
  signed transaction cookie, a fixed callback, exact application and scope
  validation (a broadened scope is rejected **before** any provider call), and
  constant-time comparison. There is no client secret in this design.
- Sessions are short-lived, HMAC-signed, `HttpOnly`, `Secure`, `SameSite=Lax`,
  `__Host-` prefixed, and rotated at login. Logout and every mutating API route
  require exact `Origin` plus the session-bound CSRF token.
- Rate limiting keys on `CF-Connecting-IP`, never on a client-supplied
  forwarded header, with a D1-backed atomic fallback.
- Missing or malformed configuration fails closed.

### Credentials

- A key is accepted only on the app's own HTTPS screen, by `POST`, behind the
  session gate. It is never in a URL, a `GET` query, a log, or chat.
- It is proven with one `videos.list` call before storage; an invalid key is
  never stored.
- At rest: AES-256-GCM under a Worker secret, wire `v1.<iv>.<ct+tag>`, fresh
  96-bit IV. **With no key material, saving is refused** — plaintext storage
  does not exist as a code path.
- Read back only as the last four characters plus timestamps. Deletion is a
  shipped button, and the screen says that real revocation is done in Google
  Cloud Console.
- Every row is scoped by `owner_id` from the first migration.

### External requests

- Allowlisted origins only: `discord.com`, `www.billboard-japan.com`,
  `www.googleapis.com`. YouTube requests use `redirect: "manual"` so a redirect
  can never carry the key to another host.
- Billboard: fixed contact-bearing User-Agent, at most one request per second
  and 20 per minute, 10-second timeout, no retry on 404, no scheduled fetching,
  and a chart date must have appeared in Billboard's own list before it may be
  requested.
- Fetched HTML is parsed into typed values. React renders text; no raw HTML
  rendering exists anywhere.
- Quota is charged before a request is issued, because failed requests are
  billed, and the daily ceiling is enforced locally.

### Honesty

- Loading, empty, and error are three distinct states.
- Collection always reports requested vs collected, and explains any shortfall.
- No sample data exists in the product; an unconnected comment screen shows an
  empty state, not placeholder comments.
- CSV cells beginning with a formula character are prefixed.

## Accepted residuals

- Cloudflare rate-limit bindings are accounted per edge location with eventual
  consistency, not as one strict global ledger. The D1 fallback is atomic but
  per-database.
- Guild membership is checked at login, not on every request, so a removed
  member keeps access for at most the remaining session lifetime (12 hours).
- Public static JavaScript contains no credential and no collected data, but it
  does reveal the API shape. That is inherent to a browser client.
- A person's own API key is spent by their own actions; ChartScope shows the
  running total but cannot refund a mistake.
