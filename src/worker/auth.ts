import {
  CHARTSCOPE_AUTH_RATE_LIMIT_EXPIRES_INDEX,
  CHARTSCOPE_AUTH_RATE_LIMIT_SCHEMA,
} from "../../db/schema";
import {
  SCOPE_GUILDS,
  SCOPE_IDENTIFY,
  scopeList,
  scopesEqual,
} from "@/lib/discord-scopes";

const DISCORD_AUTHORIZE_URL = "https://discord.com/oauth2/authorize";
const DISCORD_API_ORIGIN = "https://discord.com";
const DISCORD_AUTHORIZATION_URL =
  `${DISCORD_API_ORIGIN}/api/v10/oauth2/@me`;
const DISCORD_GUILDS_URL =
  `${DISCORD_API_ORIGIN}/api/v10/users/@me/guilds`;

const OAUTH_TTL_SECONDS = 5 * 60;
const SESSION_TTL_SECONDS = 12 * 60 * 60;
const MAX_PROVIDER_TOKEN_LENGTH = 4096;
const MAX_COMPLETION_BODY_BYTES = 6144;
const RATE_LIMIT_RETRY_SECONDS = 60;
const encoder = new TextEncoder();

/**
 * A surface is one authentication realm: its own Worker name, its own D1
 * database, its own Discord application, and its own cookie names. The
 * `__Host-` prefix already forbids a `Domain` attribute, so a session is bound
 * to exactly one hostname and can never be replayed on a sibling app that
 * shares the parent domain. The signed payload also carries the surface, so a
 * cookie moved between realms fails validation rather than being trusted.
 */
export type ChartScopeSurface = "member" | "owner";

const SURFACE_COOKIES = {
  member: {
    oauth: "__Host-chartscope_member_oauth",
    session: "__Host-chartscope_member_session",
  },
  owner: {
    oauth: "__Host-chartscope_oauth",
    session: "__Host-chartscope_session",
  },
} as const;

interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface D1PreparedStatementBinding {
  all(): Promise<D1ResultBinding>;
  bind(
    ...values: Array<null | number | string>
  ): D1PreparedStatementBinding;
  first(): Promise<Record<string, unknown> | null>;
  run(): Promise<D1ResultBinding>;
}

export interface D1ResultBinding {
  results?: Array<Record<string, unknown>>;
  success?: boolean;
}

export interface D1DatabaseBinding {
  batch(
    statements: D1PreparedStatementBinding[],
  ): Promise<D1ResultBinding[]>;
  prepare(query: string): D1PreparedStatementBinding;
}

export interface ChartScopeAuthEnv {
  AUTH_CALLBACK_RATE_LIMITER?: RateLimitBinding;
  AUTH_START_RATE_LIMITER?: RateLimitBinding;
  CHARTSCOPE_ALLOWED_DISCORD_USER_IDS?: string;
  CHARTSCOPE_CONTACT?: string;
  CHARTSCOPE_CREDENTIAL_KEY?: string;
  CHARTSCOPE_DISCORD_CLIENT_ID?: string;
  CHARTSCOPE_MEMBER_ACCESS_MODE?: string;
  CHARTSCOPE_PUBLIC_ORIGIN?: string;
  CHARTSCOPE_REQUIRED_GUILD_ID?: string;
  CHARTSCOPE_SESSION_SECRET?: string;
  CHARTSCOPE_SURFACE?: string;
  DB?: D1DatabaseBinding;
}

export interface AuthConfig {
  allowedDiscordUserIds: ReadonlySet<string>;
  clientId: string;
  cookies: { oauth: string; session: string };
  memberAccessOpen: boolean;
  origin: string;
  redirectUri: string;
  requiredGuildId: string | null;
  scope: string;
  sessionSecret: string;
  surface: ChartScopeSurface;
}

interface OAuthTransaction {
  exp: number;
  state: string;
  v: 1;
}

export interface ChartScopeSession {
  avatar: string | null;
  csrf: string;
  discordId: string;
  displayName: string;
  exp: number;
  iat: number;
  // The surface this session was minted for, inside the signed payload.
  // Cookie names and per-surface secrets already separate the realms, but both
  // of those are operational discipline; this makes a cross-surface replay a
  // signature-level impossibility instead. Added while nothing is deployed —
  // adding it later would invalidate every live session.
  surface: ChartScopeSurface;
  v: 1;
}

interface AuthDependencies {
  fetch?: typeof fetch;
  now?: () => number;
}

interface DiscordUserResponse {
  avatar: string | null;
  global_name: string | null;
  id: string;
  username: string;
}

interface DiscordAuthorizationResponse {
  application: {
    id: string;
  };
  scopes: string[];
  user: DiscordUserResponse;
}

function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function hasExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
): boolean {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return (
    actual.length === sortedExpected.length &&
    actual.every((key, index) => key === sortedExpected[index])
  );
}

function isDiscordSnowflake(value: string): boolean {
  return /^[1-9][0-9]{16,19}$/u.test(value);
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

export function parseSurface(value: unknown): ChartScopeSurface {
  return value === "member" ? "member" : "owner";
}

export function parseConfig(env: ChartScopeAuthEnv): AuthConfig | null {
  const origin = env.CHARTSCOPE_PUBLIC_ORIGIN?.trim() ?? "";
  const clientId = env.CHARTSCOPE_DISCORD_CLIENT_ID?.trim() ?? "";
  const sessionSecret = env.CHARTSCOPE_SESSION_SECRET ?? "";
  const allowlistRaw =
    env.CHARTSCOPE_ALLOWED_DISCORD_USER_IDS ?? "";
  const surface = parseSurface(env.CHARTSCOPE_SURFACE);
  const requiredGuildIdRaw =
    env.CHARTSCOPE_REQUIRED_GUILD_ID?.trim() ?? "";

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return null;
  }
  if (
    parsedOrigin.protocol !== "https:" ||
    parsedOrigin.origin !== origin ||
    parsedOrigin.pathname !== "/" ||
    parsedOrigin.search !== "" ||
    parsedOrigin.hash !== "" ||
    !isDiscordSnowflake(clientId) ||
    encoder.encode(sessionSecret).byteLength < 32
  ) {
    return null;
  }

  const allowedDiscordUserIds = new Set(
    allowlistRaw
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );
  if (
    [...allowedDiscordUserIds].some(
      (value) => !isDiscordSnowflake(value),
    )
  ) {
    return null;
  }

  const requiredGuildId =
    requiredGuildIdRaw && isDiscordSnowflake(requiredGuildIdRaw)
      ? requiredGuildIdRaw
      : null;
  if (requiredGuildIdRaw && !requiredGuildId) {
    return null;
  }

  // Owner is an explicit person list; member is a Discord guild. A surface
  // with neither gate would admit the whole internet, so it stays unconfigured.
  if (surface === "owner" && allowedDiscordUserIds.size === 0) {
    return null;
  }
  if (
    surface === "member" &&
    !requiredGuildId &&
    allowedDiscordUserIds.size === 0
  ) {
    return null;
  }

  return {
    allowedDiscordUserIds,
    clientId,
    cookies: SURFACE_COOKIES[surface],
    // Paused by default: the member surface stays shut until it is opened
    // deliberately, after review.
    memberAccessOpen:
      surface === "owner" ||
      env.CHARTSCOPE_MEMBER_ACCESS_MODE?.trim() === "open",
    origin,
    redirectUri: `${origin}/auth/discord/callback`,
    requiredGuildId: surface === "member" ? requiredGuildId : null,
    scope:
      surface === "member" && requiredGuildId
        ? `${SCOPE_IDENTIFY} ${SCOPE_GUILDS}`
        : SCOPE_IDENTIFY,
    sessionSecret,
    surface,
  };
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
}

function base64UrlToBytes(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) {
    return null;
  }
  const remainder = value.length % 4;
  if (remainder === 1) {
    return null;
  }
  const padded =
    value.replaceAll("-", "+").replaceAll("_", "/") +
    (remainder === 0 ? "" : "=".repeat(4 - remainder));
  try {
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (character) =>
      character.charCodeAt(0),
    );
    return bytesToBase64Url(bytes) === value ? bytes : null;
  } catch {
    return null;
  }
}

function randomOpaque(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { hash: "SHA-256", name: "HMAC" },
    false,
    ["sign", "verify"],
  );
}

async function seal(
  value: OAuthTransaction | ChartScopeSession,
  secret: string,
): Promise<string> {
  const payload = bytesToBase64Url(
    encoder.encode(JSON.stringify(value)),
  );
  const signed = `v1.${payload}`;
  const signature = await crypto.subtle.sign(
    "HMAC",
    await importHmacKey(secret),
    encoder.encode(signed),
  );
  return `${signed}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

async function unseal(
  token: string,
  secret: string,
): Promise<unknown | null> {
  if (token.length > 4096) {
    return null;
  }
  const parts = token.split(".");
  if (
    parts.length !== 3 ||
    parts[0] !== "v1" ||
    !parts[1] ||
    !parts[2]
  ) {
    return null;
  }
  const payloadBytes = base64UrlToBytes(parts[1]);
  const signatureBytes = base64UrlToBytes(parts[2]);
  if (!payloadBytes || !signatureBytes) {
    return null;
  }
  const verified = await crypto.subtle.verify(
    "HMAC",
    await importHmacKey(secret),
    Uint8Array.from(signatureBytes).buffer,
    encoder.encode(`v1.${parts[1]}`),
  );
  if (!verified) {
    return null;
  }
  try {
    return JSON.parse(new TextDecoder().decode(payloadBytes)) as unknown;
  } catch {
    return null;
  }
}

function parseCookies(request: Request): ReadonlyMap<string, string> {
  const cookies = new Map<string, string>();
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) {
      continue;
    }
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name && value && !cookies.has(name)) {
      cookies.set(name, value);
    }
  }
  return cookies;
}

function cookie(
  name: string,
  value: string,
  maxAge: number,
  path: string,
): string {
  return [
    `${name}=${value}`,
    `Max-Age=${maxAge}`,
    `Path=${path}`,
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
  ].join("; ");
}

function clearCookie(name: string, path: string): string {
  return [
    `${name}=`,
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    `Path=${path}`,
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
  ].join("; ");
}

export function securityHeaders(initial?: HeadersInit): Headers {
  const headers = new Headers(initial);
  headers.set("cache-control", "no-store");
  headers.set(
    "content-security-policy",
    "default-src 'none'; frame-ancestors 'none'",
  );
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-chartscope-auth-gate", "v1");
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-frame-options", "DENY");
  return headers;
}

function redirect(
  location: string,
  setCookies: readonly string[] = [],
): Response {
  const headers = securityHeaders({ location });
  for (const setCookie of setCookies) {
    headers.append("set-cookie", setCookie);
  }
  return new Response(null, { headers, status: 302 });
}

function authError(
  config: AuthConfig | null,
  error:
    | "cancelled"
    | "closed"
    | "expired"
    | "failed"
    | "forbidden"
    | "unavailable",
  clearTransaction = false,
): Response {
  const origin = config?.origin ?? "";
  const location = origin
    ? `${origin}/login?error=${error}`
    : `/login?error=${error}`;
  return redirect(
    location,
    clearTransaction && config
      ? [clearCookie(config.cookies.oauth, "/")]
      : [],
  );
}

export function json(
  body: Record<string, unknown>,
  status: number,
): Response {
  return Response.json(body, {
    headers: securityHeaders({
      "content-type": "application/json; charset=utf-8",
    }),
    status,
  });
}

function methodNotAllowed(allow: string): Response {
  return new Response(null, {
    headers: securityHeaders({ allow }),
    status: 405,
  });
}

function rateLimited(
  config: AuthConfig | null,
  clearTransaction = false,
  retryAfterSeconds = RATE_LIMIT_RETRY_SECONDS,
): Response {
  const headers = securityHeaders({
    "content-type": "text/plain; charset=utf-8",
    "retry-after": String(retryAfterSeconds),
  });
  if (clearTransaction && config) {
    headers.append("set-cookie", clearCookie(config.cookies.oauth, "/"));
  }
  return new Response(
    "Too many authentication attempts. Please try again shortly.",
    { headers, status: 429 },
  );
}

function trustedClientKey(request: Request): string {
  const value = request.headers.get("cf-connecting-ip") ?? "";
  return /^[0-9A-Fa-f:.]{2,64}$/u.test(value) ? value : "unknown";
}

type RateLimitDecision =
  | { kind: "allowed" }
  | { kind: "limited"; retryAfterSeconds: number }
  | { kind: "unavailable" };

async function d1RateLimit(
  database: D1DatabaseBinding,
  request: Request,
  route: "callback" | "start",
  nowMs: number,
): Promise<RateLimitDecision> {
  try {
    const clientDigest = await crypto.subtle.digest(
      "SHA-256",
      encoder.encode(trustedClientKey(request)),
    );
    const clientHash = [...new Uint8Array(clientDigest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    const window = Math.floor(nowMs / 60_000);
    const bucket = `${route}:${window}:${clientHash}`;
    const expiresAt = (window + 2) * 60;
    const results = await database.batch([
      database.prepare(CHARTSCOPE_AUTH_RATE_LIMIT_SCHEMA),
      database.prepare(CHARTSCOPE_AUTH_RATE_LIMIT_EXPIRES_INDEX),
      database
        .prepare(
          "INSERT INTO chartscope_auth_rate_limits " +
            "(bucket, request_count, expires_at) VALUES (?1, 1, ?2) " +
            "ON CONFLICT(bucket) DO UPDATE SET " +
            "request_count = request_count + 1, " +
            "expires_at = excluded.expires_at " +
            "RETURNING request_count",
        )
        .bind(bucket, expiresAt),
      database
        .prepare(
          "DELETE FROM chartscope_auth_rate_limits " +
            "WHERE expires_at < ?1",
        )
        .bind(Math.floor(nowMs / 1_000)),
    ]);
    const counterResult = results[2];
    const count = counterResult?.results?.[0]?.request_count;
    if (
      results.length !== 4 ||
      results.some((result) => result.success !== true) ||
      counterResult?.results?.length !== 1 ||
      typeof count !== "number" ||
      !Number.isSafeInteger(count) ||
      count < 1
    ) {
      return { kind: "unavailable" };
    }
    if (count <= 10) {
      return { kind: "allowed" };
    }
    return {
      kind: "limited",
      retryAfterSeconds: Math.max(
        1,
        Math.ceil(((window + 1) * 60_000 - nowMs) / 1_000),
      ),
    };
  } catch {
    return { kind: "unavailable" };
  }
}

async function consumeRateLimit(
  binding: RateLimitBinding | undefined,
  database: D1DatabaseBinding | undefined,
  request: Request,
  route: "callback" | "start",
  nowMs: number,
): Promise<RateLimitDecision> {
  if (!binding) {
    return database
      ? d1RateLimit(database, request, route, nowMs)
      : { kind: "unavailable" };
  }
  try {
    const clientResult = await binding.limit({
      key: `chartscope-discord-${route}:client:${trustedClientKey(request)}`,
    });
    return clientResult.success
      ? { kind: "allowed" }
      : {
          kind: "limited",
          retryAfterSeconds: RATE_LIMIT_RETRY_SECONDS,
        };
  } catch {
    return { kind: "unavailable" };
  }
}

function validOAuthTransaction(
  value: unknown,
): value is OAuthTransaction {
  return (
    isPlainObject(value) &&
    hasExactKeys(value, ["exp", "state", "v"]) &&
    value.v === 1 &&
    isSafeInteger(value.exp) &&
    typeof value.state === "string" &&
    /^[A-Za-z0-9_-]{40,128}$/u.test(value.state)
  );
}

function validSession(
  value: unknown,
  surface: ChartScopeSurface,
): value is ChartScopeSession {
  return (
    isPlainObject(value) &&
    hasExactKeys(value, [
      "avatar",
      "csrf",
      "discordId",
      "displayName",
      "exp",
      "iat",
      "surface",
      "v",
    ]) &&
    value.v === 1 &&
    (value.surface === "member" || value.surface === "owner") &&
    typeof value.discordId === "string" &&
    isDiscordSnowflake(value.discordId) &&
    typeof value.displayName === "string" &&
    value.displayName.length > 0 &&
    value.displayName.length <= 80 &&
    (value.avatar === null ||
      (typeof value.avatar === "string" &&
        /^[A-Za-z0-9_]{1,128}$/u.test(value.avatar))) &&
    typeof value.csrf === "string" &&
    /^[A-Za-z0-9_-]{40,128}$/u.test(value.csrf) &&
    isSafeInteger(value.iat) &&
    isSafeInteger(value.exp) &&
    value.exp > value.iat &&
    value.exp - value.iat === SESSION_TTL_SECONDS &&
    value.surface === surface
  );
}

export async function constantEqual(
  left: string,
  right: string,
): Promise<boolean> {
  const leftDigest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(left),
  );
  const rightDigest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(right),
  );
  const leftBytes = new Uint8Array(leftDigest);
  const rightBytes = new Uint8Array(rightDigest);
  let difference = 0;
  for (let index = 0; index < leftBytes.length; index += 1) {
    difference |= leftBytes[index] ^ rightBytes[index];
  }
  return difference === 0 && left.length === right.length;
}

function requestMatchesOrigin(
  request: Request,
  config: AuthConfig,
): boolean {
  try {
    return new URL(request.url).origin === config.origin;
  } catch {
    return false;
  }
}

async function handleStart(
  request: Request,
  env: ChartScopeAuthEnv,
  config: AuthConfig | null,
  nowMs: number,
): Promise<Response> {
  if (!config || !requestMatchesOrigin(request, config)) {
    return authError(config, "unavailable");
  }
  if (!config.memberAccessOpen) {
    return authError(config, "closed");
  }
  const limit = await consumeRateLimit(
    env.AUTH_START_RATE_LIMITER,
    env.DB,
    request,
    "start",
    nowMs,
  );
  if (limit.kind === "unavailable") {
    return authError(config, "unavailable");
  }
  if (limit.kind === "limited") {
    return rateLimited(config, false, limit.retryAfterSeconds);
  }

  const state = randomOpaque();
  const transaction: OAuthTransaction = {
    exp: Math.floor(nowMs / 1000) + OAUTH_TTL_SECONDS,
    state,
    v: 1,
  };
  const authorization = new URL(DISCORD_AUTHORIZE_URL);
  authorization.searchParams.set("client_id", config.clientId);
  authorization.searchParams.set("response_type", "token");
  authorization.searchParams.set("redirect_uri", config.redirectUri);
  authorization.searchParams.set("scope", config.scope);
  authorization.searchParams.set("state", state);

  return redirect(authorization.href, [
    cookie(
      config.cookies.oauth,
      await seal(transaction, config.sessionSecret),
      OAUTH_TTL_SECONDS,
      "/",
    ),
  ]);
}

function validImplicitSuccess(
  value: unknown,
): value is {
  accessToken: string;
  scope: string;
  state: string;
  tokenType: "Bearer";
} {
  return (
    isPlainObject(value) &&
    hasExactKeys(value, [
      "accessToken",
      "scope",
      "state",
      "tokenType",
    ]) &&
    typeof value.accessToken === "string" &&
    value.accessToken.length > 0 &&
    value.accessToken.length <= MAX_PROVIDER_TOKEN_LENGTH &&
    /^[A-Za-z0-9._~-]+$/u.test(value.accessToken) &&
    value.tokenType === "Bearer" &&
    typeof value.scope === "string" &&
    /^[A-Za-z0-9 _.-]{1,128}$/u.test(value.scope) &&
    typeof value.state === "string" &&
    /^[A-Za-z0-9_-]{40,128}$/u.test(value.state)
  );
}

function validImplicitCancellation(
  value: unknown,
): value is { error: string; state: string } {
  return (
    isPlainObject(value) &&
    hasExactKeys(value, ["error", "state"]) &&
    typeof value.error === "string" &&
    /^[A-Za-z0-9_]{1,128}$/u.test(value.error) &&
    typeof value.state === "string" &&
    /^[A-Za-z0-9_-]{40,128}$/u.test(value.state)
  );
}

function validDiscordUser(
  value: unknown,
): value is DiscordUserResponse {
  return (
    isPlainObject(value) &&
    typeof value.id === "string" &&
    isDiscordSnowflake(value.id) &&
    typeof value.username === "string" &&
    value.username.length > 0 &&
    value.username.length <= 80 &&
    (value.global_name === null ||
      (typeof value.global_name === "string" &&
        value.global_name.length > 0 &&
        value.global_name.length <= 80)) &&
    (value.avatar === null ||
      (typeof value.avatar === "string" &&
        /^[A-Za-z0-9_]{1,128}$/u.test(value.avatar)))
  );
}

function validDiscordAuthorization(
  value: unknown,
  config: AuthConfig,
): value is DiscordAuthorizationResponse {
  const expected = scopeList(config.scope);
  if (
    !isPlainObject(value) ||
    !isPlainObject(value.application) ||
    value.application.id !== config.clientId ||
    !Array.isArray(value.scopes) ||
    value.scopes.length !== expected.length
  ) {
    return false;
  }
  const granted = (value.scopes as unknown[])
    .map((scope) => String(scope))
    .sort();
  if (granted.some((scope, index) => scope !== expected[index])) {
    return false;
  }
  return validDiscordUser(value.user);
}

async function readCompletionBody(
  request: Request,
): Promise<
  | { kind: "ok"; value: unknown }
  | { kind: "invalid" }
  | { kind: "too-large" }
> {
  const length = request.headers.get("content-length");
  if (length !== null) {
    if (!/^[0-9]+$/u.test(length)) {
      return { kind: "invalid" };
    }
    if (Number(length) > MAX_COMPLETION_BODY_BYTES) {
      return { kind: "too-large" };
    }
  }

  const body = request.body;
  if (!body) {
    return { kind: "invalid" };
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      totalBytes += value.byteLength;
      if (totalBytes > MAX_COMPLETION_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return { kind: "too-large" };
      }
      chunks.push(value);
    }
  } catch {
    return { kind: "invalid" };
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let raw: string;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { kind: "ok", value: JSON.parse(raw) as unknown };
  } catch {
    return { kind: "invalid" };
  }
}

/**
 * Guild membership check for the member surface. Fails closed: a transport
 * error, a malformed body, or a missing guild all deny the login.
 */
async function isGuildMember(
  fetcher: typeof fetch,
  accessToken: string,
  requiredGuildId: string,
): Promise<boolean> {
  try {
    const response = await fetcher(DISCORD_GUILDS_URL, {
      headers: {
        accept: "application/json",
        authorization: `Bearer ${accessToken}`,
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      return false;
    }
    const body: unknown = await response.json();
    if (!Array.isArray(body) || body.length > 500) {
      return false;
    }
    return body.some(
      (guild) =>
        isPlainObject(guild) &&
        typeof guild.id === "string" &&
        guild.id === requiredGuildId,
    );
  } catch {
    return false;
  }
}

async function handleComplete(
  request: Request,
  env: ChartScopeAuthEnv,
  config: AuthConfig | null,
  nowMs: number,
  fetcher: typeof fetch,
): Promise<Response> {
  if (!config || !requestMatchesOrigin(request, config)) {
    return authError(config, "unavailable", true);
  }
  if (!config.memberAccessOpen) {
    return authError(config, "closed", true);
  }
  if (request.headers.get("origin") !== config.origin) {
    return json({ error: "forbidden" }, 403);
  }
  const mediaType = (request.headers.get("content-type") ?? "")
    .split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  if (mediaType !== "application/json") {
    return json({ error: "unsupported_media_type" }, 415);
  }
  const parsedBody = await readCompletionBody(request);
  if (parsedBody.kind === "too-large") {
    return json({ error: "payload_too_large" }, 413);
  }
  if (
    parsedBody.kind !== "ok" ||
    (!validImplicitSuccess(parsedBody.value) &&
      !validImplicitCancellation(parsedBody.value))
  ) {
    return authError(config, "failed", true);
  }
  const completion = parsedBody.value;
  if (
    validImplicitSuccess(completion) &&
    !scopesEqual(completion.scope, config.scope)
  ) {
    return authError(config, "failed", true);
  }

  const sealedTransaction =
    parseCookies(request).get(config.cookies.oauth) ?? "";
  const transaction = await unseal(
    sealedTransaction,
    config.sessionSecret,
  );
  if (!validOAuthTransaction(transaction)) {
    return authError(config, "failed", true);
  }
  const nowSeconds = Math.floor(nowMs / 1000);
  if (transaction.exp <= nowSeconds) {
    return authError(config, "expired", true);
  }
  if (!(await constantEqual(transaction.state, completion.state))) {
    return authError(config, "failed");
  }
  const limit = await consumeRateLimit(
    env.AUTH_CALLBACK_RATE_LIMITER,
    env.DB,
    request,
    "callback",
    nowMs,
  );
  if (limit.kind === "unavailable") {
    return authError(config, "unavailable", true);
  }
  if (limit.kind === "limited") {
    return rateLimited(config, true, limit.retryAfterSeconds);
  }
  if (validImplicitCancellation(completion)) {
    return authError(config, "cancelled", true);
  }

  let user: DiscordUserResponse;
  try {
    const authorizationResponse = await fetcher(
      DISCORD_AUTHORIZATION_URL,
      {
        headers: {
          accept: "application/json",
          authorization: `Bearer ${completion.accessToken}`,
        },
        signal: AbortSignal.timeout(8_000),
      },
    );
    const authorizationBody: unknown = authorizationResponse.ok
      ? await authorizationResponse.json()
      : null;
    if (!validDiscordAuthorization(authorizationBody, config)) {
      return authError(config, "failed", true);
    }
    user = authorizationBody.user;
  } catch {
    return authError(config, "failed", true);
  }

  const displayName = (user.global_name ?? user.username).trim();
  const allowedByList = config.allowedDiscordUserIds.has(user.id);
  if (!allowedByList) {
    if (!config.requiredGuildId) {
      return authError(config, "forbidden", true);
    }
    const member = await isGuildMember(
      fetcher,
      completion.accessToken,
      config.requiredGuildId,
    );
    if (!member) {
      return authError(config, "forbidden", true);
    }
  }
  if (
    !displayName ||
    displayName.length > 80 ||
    /\p{Cc}/u.test(displayName)
  ) {
    return authError(config, "failed", true);
  }

  const session: ChartScopeSession = {
    avatar: user.avatar,
    csrf: randomOpaque(),
    discordId: user.id,
    displayName,
    exp: nowSeconds + SESSION_TTL_SECONDS,
    iat: nowSeconds,
    surface: config.surface,
    v: 1,
  };
  return redirect(`${config.origin}/`, [
    cookie(
      config.cookies.session,
      await seal(session, config.sessionSecret),
      SESSION_TTL_SECONDS,
      "/",
    ),
    clearCookie(config.cookies.oauth, "/"),
  ]);
}

export async function readSession(
  request: Request,
  env: ChartScopeAuthEnv,
  nowMs = Date.now(),
): Promise<ChartScopeSession | null> {
  const config = parseConfig(env);
  if (!config || !requestMatchesOrigin(request, config)) {
    return null;
  }
  const sealedSession =
    parseCookies(request).get(config.cookies.session) ?? "";
  const session = await unseal(
    sealedSession,
    config.sessionSecret,
  );
  const nowSeconds = Math.floor(nowMs / 1000);
  if (
    !validSession(session, config.surface) ||
    session.iat > nowSeconds + 60 ||
    session.exp <= nowSeconds
  ) {
    return null;
  }
  // Closing the surface is a real stop switch: it also invalidates sessions
  // already issued, instead of leaving them alive for up to 12 hours.
  if (!config.memberAccessOpen) {
    return null;
  }
  // A person list, when configured without a guild fallback, is re-checked on
  // every request so removing an id revokes access immediately. The member
  // surface trusts its 12-hour signed session; the guild is checked at login.
  if (
    !config.requiredGuildId &&
    !config.allowedDiscordUserIds.has(session.discordId)
  ) {
    return null;
  }
  return session;
}

const PUBLIC_PATHS = new Set([
  "/apple-touch-icon.png",
  "/auth/discord/callback",
  "/auth/discord/complete",
  "/auth/discord/start",
  "/auth/logout",
  "/auth/me",
  "/chartscope-app-icon.png",
  "/chartscope-icon.png",
  "/favicon-32.png",
  "/favicon.svg",
  "/icon-192.png",
  "/icon-512.png",
  "/login",
  "/theme.js",
]);

function publicPath(pathname: string): boolean {
  return PUBLIC_PATHS.has(pathname) || pathname.startsWith("/_next/static/");
}

export function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

export async function authGateResponse(
  request: Request,
  env: ChartScopeAuthEnv,
  nowMs = Date.now(),
): Promise<Response | null> {
  const url = new URL(request.url);
  if (publicPath(url.pathname)) {
    return null;
  }
  const config = parseConfig(env);
  // `/api/*` is deliberately absent from PUBLIC_PATHS, so it inherits
  // deny-by-default. It answers with JSON rather than an HTML redirect, so the
  // browser can tell "signed out" apart from "no results".
  const api = isApiPath(url.pathname);
  if (!config) {
    return api ? json({ error: "unavailable" }, 503) : redirect("/login");
  }
  if (!requestMatchesOrigin(request, config)) {
    return api
      ? json({ error: "unavailable" }, 503)
      : new Response("Authentication unavailable", {
          headers: securityHeaders({
            "content-type": "text/plain; charset=utf-8",
          }),
          status: 503,
        });
  }
  const session = await readSession(request, env, nowMs);
  if (session) {
    return null;
  }
  return api
    ? json({ error: "unauthenticated" }, 401)
    : redirect(`${config.origin}/login`);
}

async function handleMe(
  request: Request,
  env: ChartScopeAuthEnv,
  nowMs: number,
): Promise<Response> {
  const config = parseConfig(env);
  if (!config || !requestMatchesOrigin(request, config)) {
    return json(
      { authenticated: false, error: "unavailable" },
      503,
    );
  }
  const session = await readSession(request, env, nowMs);
  if (!session) {
    return json({ authenticated: false, surface: config.surface }, 401);
  }
  return json(
    {
      authenticated: true,
      csrfToken: session.csrf,
      surface: config.surface,
      user: {
        avatar: session.avatar,
        discordId: session.discordId,
        displayName: session.displayName,
      },
    },
    200,
  );
}

async function handleLogout(
  request: Request,
  env: ChartScopeAuthEnv,
  nowMs: number,
): Promise<Response> {
  const config = parseConfig(env);
  const session = await readSession(request, env, nowMs);
  const csrf = request.headers.get("x-csrf-token") ?? "";
  if (
    !config ||
    request.headers.get("origin") !== config.origin ||
    !session ||
    csrf.length > 256 ||
    !(await constantEqual(session.csrf, csrf))
  ) {
    return json({ error: "forbidden" }, 403);
  }
  return new Response(null, {
    headers: securityHeaders({
      "set-cookie": clearCookie(config.cookies.session, "/"),
    }),
    status: 204,
  });
}

/**
 * Shared check for every state-changing API route: exact Origin plus the
 * session-bound CSRF token — the rule logout already uses.
 */
export async function csrfAccepted(
  request: Request,
  config: AuthConfig,
  session: ChartScopeSession,
): Promise<boolean> {
  const csrf = request.headers.get("x-csrf-token") ?? "";
  return (
    request.headers.get("origin") === config.origin &&
    csrf.length <= 256 &&
    (await constantEqual(session.csrf, csrf))
  );
}

export async function handleAuthRequest(
  request: Request,
  env: ChartScopeAuthEnv,
  dependencies: AuthDependencies = {},
): Promise<Response | null> {
  const pathname = new URL(request.url).pathname;
  const nowMs = (dependencies.now ?? Date.now)();
  const fetcher = dependencies.fetch ?? fetch;
  const config = parseConfig(env);

  if (pathname === "/auth/discord/start") {
    return request.method === "GET"
      ? handleStart(request, env, config, nowMs)
      : methodNotAllowed("GET");
  }
  if (pathname === "/auth/discord/complete") {
    return request.method === "POST"
      ? handleComplete(
          request,
          env,
          config,
          nowMs,
          fetcher,
        )
      : methodNotAllowed("POST");
  }
  if (pathname === "/auth/me") {
    return request.method === "GET"
      ? handleMe(request, env, nowMs)
      : methodNotAllowed("GET");
  }
  if (pathname === "/auth/logout") {
    return request.method === "POST"
      ? handleLogout(request, env, nowMs)
      : methodNotAllowed("POST");
  }
  return null;
}
