# ChartScope

Pick a month, read that month's Billboard JAPAN Hot 100, choose a song, and
collect that song's YouTube comments into a spreadsheet.

You run it on your own Cloudflare account, and it uses **your own** YouTube
Data API key. Nobody else's quota, nobody else's server.

![The chart screen](docs/screenshot-chart.png)

## What it does

- **Real chart data.** The Worker reads Billboard JAPAN's public pages for a
  month's chart weeks and for one week's Hot 100, parses them into typed
  values, and caches the result in D1. A week whose chart date has passed is a
  settled fact and is cached permanently; the current week expires after six
  hours.
- **Real comments.** With your API key, it collects up to 500 comments per
  video through `commentThreads.list` and always reports **requested vs
  collected**. If it got fewer than you asked for, it says why.
- **Your key stays yours.** It is entered only on the app's own HTTPS screen,
  proven with one API call before it is stored, encrypted at rest with
  AES-256-GCM, and shown afterwards only as `••••••••1234`. There is a
  disconnect button, and the screen reminds you to delete the key in Google
  Cloud Console too — that is the revocation that actually counts.
- CSV export with a UTF-8 BOM and spreadsheet-formula neutralisation.
- Separate desktop (sidebar) and mobile (bottom navigation) layouts, three
  accent themes.

## What it deliberately does not do

- No background or scheduled fetching. It requests something when you press a
  button, and not otherwise.
- No storing of collected comments on the server.
- No sample or placeholder data anywhere. An unconnected comment screen shows
  an empty state, never invented comments.
- No AI. It collects and lists what is published; it does not summarise or
  score anything.
- No automatic "this is the official video" decision. YouTube's API exposes no
  field that marks an official artist channel, so the app offers candidates and
  you choose.

## Requirements

- A Cloudflare account (the free plan is enough)
- A Discord application, for sign-in
- Node.js 22 or newer
- Your own YouTube Data API key — created later, inside the app

## Setup

### 1. Install and configure

```bash
git clone https://github.com/YOUR_GITHUB_ACCOUNT/chartscope.git
cd chartscope
npm ci
cp wrangler.example.jsonc wrangler.jsonc
```

Open `wrangler.jsonc` and replace the four `REPLACE_` values. `wrangler.jsonc`
is git-ignored, so your hostname and ids never end up in a commit.

### 2. Create a Discord application

At <https://discord.com/developers/applications>, create an application and add
this OAuth2 redirect:

```
https://<your-hostname>/auth/discord/callback
```

Copy the **client id** into `CHARTSCOPE_DISCORD_CLIENT_ID`.

This project uses the OAuth2 **implicit grant**, so there is no client secret
to store. If you are asked for one, you are on the wrong screen.

Decide who may sign in:

- **A Discord server** — set `CHARTSCOPE_REQUIRED_GUILD_ID` to that server's
  id. Anyone in the server can sign in.
- **Named people** — remove `CHARTSCOPE_REQUIRED_GUILD_ID` and set
  `CHARTSCOPE_ALLOWED_DISCORD_USER_IDS` to a comma-separated list of Discord
  user ids instead.

One of the two must be set. With neither, the app refuses to start rather than
letting everyone in.

### 3. Create the database

```bash
npx wrangler d1 create chartscope_member_db
```

Put the returned `database_id` into `wrangler.jsonc`, then:

```bash
npm run d1:migrate
```

### 4. Set the two secrets

```bash
# 32+ bytes of signing material for the session cookie
npx wrangler secret put CHARTSCOPE_SESSION_SECRET --env member

# base64 of exactly 32 random bytes: openssl rand -base64 32
npx wrangler secret put CHARTSCOPE_CREDENTIAL_KEY --env member
```

`CHARTSCOPE_CREDENTIAL_KEY` encrypts stored API keys. **Without it, saving a
key is refused with a 503** — the app never falls back to storing a key in the
clear. That is intended; set the secret.

### 5. Deploy

```bash
npm run build
npm run deploy
```

`npm run deploy` runs a gate first: it refuses while `wrangler.jsonc` still
holds `REPLACE_` values, while a `.env` or `.dev.vars` file exists in the tree,
or while `out/` is older than `src/`.

### 6. Open it

The app ships **closed**: `CHARTSCOPE_MEMBER_ACCESS_MODE` is `"closed"` and
sign-in is refused with an honest message. When you are ready, set it to
`"open"`, rebuild, and deploy again.

Closing it later is a real stop switch — it also invalidates sessions that were
already issued.

## Getting your YouTube API key

Do this inside the app: sign in, open **接続設定 / Connection**, and follow the
four steps. In short:

1. Enable **YouTube Data API v3** in Google Cloud.
2. Create an **API key** (not an OAuth client).
3. Restrict it to *YouTube Data API v3*. Use an **IP** restriction, not an HTTP
   referrer restriction — this key is used from a server.
4. Paste it into the app. It is checked with one API call before being saved.

The API has a free daily quota of 10,000 units. This app charges quota *before*
it makes a request, because Google bills failed requests too, and it refuses
locally once your daily budget is spent instead of burning the rest.

Costs: a comment page is 1 unit per 100 comments, looking up a video by URL is
1 unit, and searching for a video by name is 100 units (capped separately at
100 searches per day).

## Development

```bash
npm run dev            # interface only
npm run dev:worker     # Worker plus static assets, via wrangler
```

## Quality gates

```bash
npm test                      # unit tests plus icon verification
npm run typecheck
npm run lint
npm run build
npm run browser:test          # real Chromium against the built export
npm run browser:test:runtime  # real workerd: fail-closed, login, API, vault
npm audit --audit-level=high
```

`browser:test:runtime` boots the actual Worker with every upstream served
in-process, and includes a full browser sign-in through the shipped client
code. It makes no external requests; a guard aborts anything that tries.

## Being a good guest

Billboard JAPAN publishes these pages for people to read, not for bulk
collection. This app is built for personal-scale research and stays that way:

- at most one request per second and 20 per minute, enforced in the Worker;
- cache-first, with settled weeks cached permanently;
- a fixed User-Agent carrying **your** contact address
  (`CHARTSCOPE_CONTACT`) — please set your own;
- no scheduled or background fetching;
- no retry on a 404, and a chart date that Billboard did not itself list is
  refused before any request is made.

Please keep those settings. If you need chart data at scale, license it.

## Security

- Every request enters the Worker before any static asset is served, so the
  session gate cannot be walked around.
- Sessions are HMAC-signed, `HttpOnly`, `Secure`, `SameSite=Lax`, `__Host-`
  prefixed, 12 hours long, and bound to the surface that issued them.
- Mutating API routes need an exact `Origin` plus a session-bound CSRF token.
- Fetched HTML is parsed into typed values. Nothing renders raw HTML.
- Stored keys are AES-256-GCM encrypted, never logged, never returned to the
  browser, and never redisplayed.

`docs/THREAT-MODEL.md` has the full picture, and `docs/LIVE-DATA-SPEC.md`
documents the external contracts and the parsing rules.

## License

MIT. See `LICENSE`.

Billboard JAPAN and YouTube are trademarks of their respective owners. This
project is not affiliated with, endorsed by, or connected to either.
