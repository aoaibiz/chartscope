# Live Data Specification

This document is the reviewed specification that `AGENTS.md` requires before a
live external integration or a credential vault may exist. It supersedes the
"Deferred live-integration controls" list that used to sit in
`docs/THREAT-MODEL.md`: every item there is an acceptance condition here.

## 0. One member surface

ChartScope ships as a single member-facing Worker:

| Worker | Hostname | Gate | Cookies |
| --- | --- | --- | --- |
| `chartscope-member` | `chartscope.example.com` | Discord guild membership | `__Host-chartscope_member_session` / `_member_oauth` |

There is no owner deployment and no owner hostname (Ao, 2026-07-28:
「俺用はいらない」). Ao signs in to the member site like any other member.

There is **one** Discord application, and it already exists —
`client_id 100000000000000010`, verified live on the interim host on
2026-07-28. The flow is the OAuth2 **implicit grant**
(`response_type=token`), so this project has no client secret anywhere.

The isolation discipline is kept even with one surface, because it is what
makes that surface safe on a shared parent domain:

- `__Host-` cookie names with no `Domain` attribute, so a session is bound to
  exactly one hostname and cannot be replayed on a sibling app under
  `example.com`;
- a dedicated Worker name and a dedicated D1 database;
- `owner_id` — the Discord user id from the verified session — on every stored
  row, from the first migration;
- fail-closed configuration parsing.

`src/worker/auth.ts` still models a surface (`ChartScopeSurface`) with its own
cookie names and gate type. Restoring a second surface later is one extra
`env` block in `wrangler.jsonc`, not a rewrite. `npm run browser:test:runtime`
keeps exercising that retained code path so it cannot rot.

**Each member brings their own YouTube API key.** The company neither pays for
nor shares provider quota, and one member's spending can never consume
another's, because the ledger is keyed by `owner_id`.

The surface ships **paused** (`CHARTSCOPE_MEMBER_ACCESS_MODE="closed"`):
`/auth/discord/start` answers `302 → /login?error=closed` until it is opened
deliberately after review.

## 1. Billboard JAPAN chart retrieval

### 1.1 Access rules (non-negotiable)

- The browser never contacts Billboard. Only the Worker does.
- Fetched HTML is never rendered. It is parsed into typed values, and React
  renders those values as text.
- One chart family only: `hot100`. The chart identifier is an allowlist, not a
  pass-through parameter.
- Fixed User-Agent containing a contact address:
  `ChartScopeBot/1.0 (+personal research; contact: you@example.com)`.
- At most **one upstream request per second** and **20 per rolling minute**,
  enforced in the Worker (D1-backed when `DB` is bound, isolate-local
  otherwise). Over budget returns `429` with an honest Japanese message; it does
  not queue indefinitely.
- Request timeout 10 s. `404` is never retried. `5xx` is not retried inside a
  request; the operator retries by pressing the button again.
- `robots.txt` on `www.billboard-japan.com` has no `User-agent: *` group, but it
  does `Disallow: /charts/` for `Googlebot-News`. The published terms of use are
  not explicit about scraping. Therefore this stays a personal-scale research
  tool: no bulk crawling, no redistribution of the raw pages, and no scheduled
  background polling. Requests happen only when the operator opens a month or a
  week.

### 1.2 Endpoints consumed

| Purpose | URL |
| --- | --- |
| Weeks in a month | `https://www.billboard-japan.com/charts/get_chartdays?a=hot100&year=YYYY&month=MM` |
| One week | `https://www.billboard-japan.com/charts/detail?a=hot100&year=YYYY&month=MM&day=DD` |

`get_chartdays` returns an `<select>` fragment:

```html
<option value="20260706">1日</option>
```

- `value` is the **chart date** (8 digits, `YYYYMMDD`).
- The label is the **publication date** day-of-month, five days earlier.
- The `value` may belong to a different month or year than the query
  (`year=2025&month=12` can return `value="20260105"`). The query parameters are
  therefore never reused; the 8-digit value is decomposed into `YYYY`, `MM`,
  `DD` and those become the detail URL.
- Publication date is derived as `chartDate - 5 days` and is only accepted when
  its day-of-month equals the label; otherwise the publication date is reported
  as unknown rather than guessed.
- A date that `get_chartdays` did not return is rejected **before** any request
  (`400`). Billboard answers unknown dates with `404`, and we must not probe.

### 1.3 Detail-page extraction contract

Verified against the real page for chart date 2026-07-27 (100/100 rows).

| Field | Source |
| --- | --- |
| Publication date | `<p class="date">[ 2026/07/22 公開]</p>` |
| Row | `<tr class="rankN">` — the row count is **not** fixed at 100 |
| Rank | `td[headers=rank].rank_td > span:first-child` |
| Movement | `td[headers=rank] span.new / .up / .down / .cont` |
| Title | `<p class="musuc_title">` — the site's own spelling, not `music_title` |
| Artist | `<p class="artist_name">` — 4 of 100 rows have no `<a>`, so tags are stripped and text is taken |
| Previous rank | `<span class="last">前回：N</span>` |
| Weeks on chart | `<td headers="times" class="times_td …">` |

Parsing fails closed: zero rows, or a row missing rank/title/artist, raises a
parse error and the API returns `502` with "チャートの読み取りに失敗しました".
Partial results are never presented as complete.

### 1.4 Caching

Billboard sends no `Cache-Control`, `ETag`, or `Last-Modified`, so ChartScope
keeps its own cache in D1 (`chartscope_chart_cache`):

- A **settled** week (chart date already in the past) is a fixed historical
  fact: cached permanently (`expires_at IS NULL`).
- The current/future week and every month's week list expire after 6 hours.
- Cache is keyed by `chart:kind:identifier` and never keyed by user input
  directly.
- With no `DB` binding the API still works, uncached, and says so.

### 1.5 "A month" means "every week in that month"

The public data has weekly granularity. A month view lists that month's weeks
and the operator opens one. No synthetic monthly aggregate is invented, because
Billboard publishes none.

## 2. YouTube comment collection

### 2.1 API contract

- `commentThreads.list`, `part=snippet`, `videoId`, `maxResults` 1–100,
  `order=time|relevance`, `pageToken`, and **`textFormat=plainText` always set**.
- Comment body is read from `snippet.topLevelComment.snippet.textDisplay`.
  `textOriginal` is not returned to third-party readers and is never relied on.
- `authorChannelId` is an **object**; the identifier is `authorChannelId.value`.
- Video resolution has two paths:
  - Paste a YouTube URL or a video ID → `videos.list` (**1 unit**).
  - Search by song and artist → `search.list` (**100 units**, separate 100
    calls/day ceiling).
- YouTube Data API v3 exposes **no field that marks an official artist
  channel**. Candidates are therefore presented for a human to confirm; the
  application never auto-selects a video.
- An API key is sufficient. OAuth is not requested, so ChartScope can never act
  as the account.

### 2.2 Honest counts and failures

- Every result states **requested N / collected M** and, when `M < N`, the
  reason.
- `0 comments` and `could not collect` are different states with different
  wording and different colours. They are never merged.
- Mapped failures: `403 commentsDisabled` → "この動画はコメントが無効です",
  `404 videoNotFound` → "動画が見つかりません", `403 quotaExceeded` →
  "本日のAPI枠を使い切りました（太平洋時間0時にリセット）", `400 keyInvalid` /
  `403 forbidden` → "APIキーが拒否されました".
- `rateLimitExceeded` is documented only for `videos.reportAbuse` and is
  therefore not special-cased for these endpoints; it falls through to the
  generic mapping.

### 2.3 Quota accounting

- Ledger `chartscope_quota_ledger`, keyed `(owner_id, provider, pt_date)`.
- The day boundary is **America/Los_Angeles midnight**, computed with
  `Intl.DateTimeFormat` and a fixed UTC-8 fallback.
- Costs charged before the request is issued, because **failed requests are
  billed by Google too**.
- Budget: 10 000 units/day total, 100 `search.list` calls/day. Exceeding either
  is refused locally with an honest message instead of burning quota.
- The connection screen shows the day's usage so the operator is never surprised.

## 3. Credential handling

### 3.1 Where a key may be entered

- Only in the app's own HTTPS connection screen, behind the existing Discord
  session gate. Never in chat, never in a URL, never in a `GET` query.
- `POST /api/credentials/youtube` with `application/json`, exact `Origin`, and
  the session-bound CSRF header. The field is `type="password"`,
  `autocomplete="off"`, and is cleared from component state after submit.

### 3.2 At rest

- AES-256-GCM. Key material comes from the Worker secret
  `CHARTSCOPE_CREDENTIAL_KEY` (base64 of exactly 32 bytes).
- **Fail closed**: with no usable key material, saving is refused with `503`.
  A credential is never written in plaintext, and never written to a log.
- Wire format `v1.<iv-b64url>.<ciphertext+tag-b64url>`, fresh 96-bit IV per
  encryption, versioned so a future scheme can be added without touching v1
  records.
- Stored columns: owner, provider, ciphertext, SHA-256 fingerprint (for quota
  and rotation detection), last 4 characters, created/verified timestamps. The
  plaintext key exists only inside a single request.

### 3.3 Verification, display, revocation

- On save, the key is proven with **one** `videos.list` call (cost 1,
  `chart=mostPopular&maxResults=1&regionCode=JP`). An invalid key is never
  stored. The response to the browser is only `valid` / `invalid` plus a mapped
  reason — never the provider's raw body.
- After saving, the UI shows only `••••••••1234`, the registration timestamp,
  and today's quota use. The key is never redisplayed, never sent back to the
  browser, never logged.
- `DELETE /api/credentials/youtube` removes the row. It is a shipping
  requirement, not a later addition. The screen also tells the operator to
  delete the key in Google Cloud Console, because true revocation is the
  operator's, not ours.
- Recommended key restrictions, shown on screen: *API restrictions = YouTube
  Data API v3 only*; *Application restrictions = IP addresses*. HTTP-referrer
  restriction is explicitly called out as wrong for server-side use.

## 4. Transport, authorization, and input schemas

- Every `/api/*` route is outside `PUBLIC_PATHS`, so the existing deny-by-default
  gate applies. Unauthenticated calls receive JSON `401` (not an HTML redirect)
  so the client can react honestly.
- Mutating routes require exact `Origin` match plus the session CSRF token, the
  same rule already used by logout.
- Request bodies are capped at 4 KiB, must be `application/json`, and are
  validated by exact-key schemas — unknown keys are rejected, not ignored.
- Allowlisted upstream origins: `https://www.billboard-japan.com` and
  `https://www.googleapis.com`. Anything else is a bug, not a configuration.
- Responses are `no-store`. The existing CSP (`connect-src 'self'`,
  `img-src 'self' data:`) is unchanged, which is why no YouTube thumbnails or
  embeds are loaded.

## 5. Honesty rules for the interface

- A screen may claim "real" only for the parts that are real. While the chart is
  live and YouTube is not connected, the chart screen shows live data and the
  comment screen shows a "未接続" empty state — it does **not** fall back to
  sample comments. Generated demo comments are removed from the product.
- Loading, empty, and error are three distinct states everywhere.
- The CSV records what was actually collected (video ID, collection time,
  requested vs collected) instead of a hard-coded "デモ" column.
- The source URL of each chart week is shown so any number can be checked
  against Billboard directly.

## 6. Acceptance conditions

1. OAuth or a revocable limited credential entered on a dedicated HTTPS page —
   satisfied by §3.1 (scoped, revocable Google API key).
2. Server-side encrypted, tenant-separated vault — §3.2, rows keyed by
   `owner_id`.
3. Input schemas, rate limits, timeouts, retries, quota budget, and deletion
   controls — §1.1, §2.3, §3.3, §4.
4. Allowlisted provider endpoints and fail-closed error mapping — §2.2, §4.
5. Audit trail: quota ledger rows and cache timestamps record what was fetched
   and when, without recording comment bodies or credentials.

## 7. Deliberately out of scope

- Background/scheduled fetching.
- Comment replies (`comments.list` on a thread) and channel statistics.
- Multi-user sharing of one API key. Each future user brings their own.
- Storing collected comments server-side. They are returned to the browser,
  exported to CSV, and not persisted.
