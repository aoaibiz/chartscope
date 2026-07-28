import { describe, expect, it, vi } from "vitest";

import {
  authGateResponse,
  handleAuthRequest,
  readSession,
  type ChartScopeAuthEnv,
} from "./auth";

const origin = "https://chartscope.example";
const allowedUserId = "100000000000000001";
const clientId = "100000000000000004";

function authEnv(
  overrides: Partial<ChartScopeAuthEnv> = {},
): ChartScopeAuthEnv {
  return {
    AUTH_CALLBACK_RATE_LIMITER: {
      limit: vi.fn(async () => ({ success: true })),
    },
    AUTH_START_RATE_LIMITER: {
      limit: vi.fn(async () => ({ success: true })),
    },
    CHARTSCOPE_ALLOWED_DISCORD_USER_IDS: allowedUserId,
    CHARTSCOPE_DISCORD_CLIENT_ID: clientId,
    CHARTSCOPE_PUBLIC_ORIGIN: origin,
    CHARTSCOPE_SESSION_SECRET:
      "0123456789abcdef0123456789abcdef0123456789abcdef",
    ...overrides,
  };
}

function cookiePair(setCookie: string): string {
  return setCookie.split(";", 1)[0] ?? "";
}

function memoryD1(options: { fail?: boolean } = {}) {
  const counts = new Map<string, number>();
  const statementState = new WeakMap<
    object,
    { query: string; values: Array<number | string> }
  >();
  let queue = Promise.resolve();
  const makeStatement = (
    query: string,
    values: Array<number | string> = [],
  ): NonNullable<ChartScopeAuthEnv["DB"]>["prepare"] extends (
    query: string,
  ) => infer Statement
    ? Statement
    : never => {
    const statement = {
      all: async () => ({ results: [], success: true }),
      bind(...boundValues: Array<number | string>) {
        return makeStatement(query, boundValues);
      },
      first: async () => null,
      run: async () => ({ results: [], success: true }),
    };
    statementState.set(statement, { query, values });
    return statement;
  };
  const database: NonNullable<ChartScopeAuthEnv["DB"]> = {
    prepare: makeStatement,
    batch(statements) {
      const execution = queue.then(() => {
        if (options.fail) {
          throw new Error("D1 unavailable");
        }
        return statements.map((statement) => {
          const state = statementState.get(statement as object);
          if (!state) {
            throw new Error("unknown prepared statement");
          }
          if (
            state.query.startsWith(
              "INSERT INTO chartscope_auth_rate_limits",
            )
          ) {
            const bucket = String(state.values[0] ?? "");
            const count = (counts.get(bucket) ?? 0) + 1;
            counts.set(bucket, count);
            return {
              results: [{ request_count: count }],
              success: true,
            };
          }
          return { results: [], success: true };
        });
      });
      queue = execution.then(
        () => undefined,
        () => undefined,
      );
      return execution;
    },
  };
  return {
    counts,
    database,
  };
}

async function startLogin(
  env = authEnv(),
  nowMs = 1_800_000_000_000,
) {
  const response = await handleAuthRequest(
    new Request(`${origin}/auth/discord/start`),
    env,
    { now: () => nowMs },
  );
  expect(response).not.toBeNull();
  expect(response?.status).toBe(302);
  const location = new URL(response?.headers.get("location") ?? "");
  const setCookie = response?.headers.get("set-cookie") ?? "";
  return {
    cookie: cookiePair(setCookie),
    location,
    nowMs,
    setCookie,
  };
}

function discordFetchFor(
  user: {
    id: string;
    username?: string;
    global_name?: string | null;
    avatar?: string | null;
  },
  authorization: {
    applicationId?: string;
    scopes?: string[];
  } = {},
) {
  return vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url === "https://discord.com/api/v10/oauth2/@me") {
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "Bearer ephemeral-access-token",
      );
      return Response.json({
        application: {
          id: authorization.applicationId ?? clientId,
          name: "ChartScope",
        },
        expires: "2099-01-01T00:00:00.000000+00:00",
        scopes: authorization.scopes ?? ["identify"],
        user: {
          avatar: null,
          global_name: null,
          username: "ao",
          ...user,
        },
      });
    }
    throw new Error(`unexpected provider URL: ${url}`);
  });
}

function completionBody(
  start: Awaited<ReturnType<typeof startLogin>>,
  overrides: Record<string, unknown> = {},
) {
  return {
    accessToken: "ephemeral-access-token",
    scope: "identify",
    state: start.location.searchParams.get("state") ?? "",
    tokenType: "Bearer",
    ...overrides,
  };
}

function completionRequest(
  start: Awaited<ReturnType<typeof startLogin>>,
  body: Record<string, unknown>,
  headers: HeadersInit = {},
) {
  return new Request(`${origin}/auth/discord/complete`, {
    body: JSON.stringify(body),
    headers: {
      "content-type": "application/json",
      cookie: start.cookie,
      origin,
      ...Object.fromEntries(new Headers(headers)),
    },
    method: "POST",
  });
}

async function completeLogin(options: {
  env?: ChartScopeAuthEnv;
  userId?: string;
  nowMs?: number;
}) {
  const env = options.env ?? authEnv();
  const start = await startLogin(env, options.nowMs);
  const fetcher = discordFetchFor({
    id: options.userId ?? allowedUserId,
    global_name: "Ao",
  });
  const callback = await handleAuthRequest(
    completionRequest(start, completionBody(start)),
    env,
    { fetch: fetcher, now: () => start.nowMs + 1_000 },
  );
  return { callback, env, fetcher, start };
}

describe("Discord auth start", () => {
  it("fails closed when any required runtime value is absent", async () => {
    const response = await handleAuthRequest(
      new Request(`${origin}/auth/discord/start`),
      authEnv({ CHARTSCOPE_SESSION_SECRET: undefined }),
    );

    expect(response?.status).toBe(302);
    expect(response?.headers.get("location")).toBe(
      "/login?error=unavailable",
    );
    expect(response?.headers.get("cache-control")).toBe("no-store");
  });

  it("mints a bound transaction and requests only identify with the implicit grant", async () => {
    const { cookie, location, setCookie } = await startLogin();

    expect(location.origin).toBe("https://discord.com");
    expect(location.pathname).toBe("/oauth2/authorize");
    expect(location.searchParams.get("response_type")).toBe("token");
    expect(location.searchParams.get("scope")).toBe("identify");
    expect(location.searchParams.get("redirect_uri")).toBe(
      `${origin}/auth/discord/callback`,
    );
    expect(location.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]{40,}$/u);
    expect(location.searchParams.has("code_challenge")).toBe(false);
    expect(location.searchParams.has("client_secret")).toBe(false);
    expect(cookie).toMatch(/^__Host-chartscope_oauth=/u);
    expect(setCookie).toContain("Path=/");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).not.toContain("Domain=");
  });

  it("fails closed without either limiter and returns 429 when the binding is exhausted", async () => {
    const unavailable = await handleAuthRequest(
      new Request(`${origin}/auth/discord/start`),
      authEnv({ AUTH_START_RATE_LIMITER: undefined }),
    );
    expect(unavailable?.headers.get("location")).toBe(
      `${origin}/login?error=unavailable`,
    );

    const exhausted = await handleAuthRequest(
      new Request(`${origin}/auth/discord/start`, {
        headers: { "cf-connecting-ip": "203.0.113.8" },
      }),
      authEnv({
        AUTH_START_RATE_LIMITER: {
          limit: vi.fn(async () => ({ success: false })),
        },
      }),
    );
    expect(exhausted?.status).toBe(429);
    expect(exhausted?.headers.get("retry-after")).toBe("60");
    expect(exhausted?.headers.get("set-cookie")).toBeNull();
    expect(exhausted?.headers.get("location")).toBeNull();
  });

  it("uses the atomic D1 fallback when Sites does not provide a rate-limit binding", async () => {
    const { database } = memoryD1();
    const env = authEnv({
      AUTH_START_RATE_LIMITER: undefined,
      DB: database,
    });
    const request = () =>
      new Request(`${origin}/auth/discord/start`, {
        headers: { "cf-connecting-ip": "203.0.113.8" },
      });
    const nowMs = 1_800_000_055_000;

    const responses = await Promise.all(
      Array.from({ length: 12 }, () =>
        handleAuthRequest(request(), env, {
          now: () => nowMs,
        })
      ),
    );
    expect(
      responses.filter((response) => response?.status === 302),
    ).toHaveLength(10);
    const limited = responses.filter(
      (response) => response?.status === 429,
    );
    expect(limited).toHaveLength(2);
    expect(limited[0]?.headers.get("retry-after")).toBe("5");
    await expect(limited[0]?.text()).resolves.toBe(
      "Too many authentication attempts. Please try again shortly.",
    );
  });

  it("fails closed when the D1 fallback cannot commit its counter", async () => {
    const response = await handleAuthRequest(
      new Request(`${origin}/auth/discord/start`),
      authEnv({
        AUTH_START_RATE_LIMITER: undefined,
        DB: memoryD1({ fail: true }).database,
      }),
    );

    expect(response?.status).toBe(302);
    expect(response?.headers.get("location")).toBe(
      `${origin}/login?error=unavailable`,
    );
  });

  it("uses only the trusted-client limiter key, avoiding a tiny shared denial bucket", async () => {
    const limit = vi.fn(async () => ({ success: true }));
    await startLogin(
      authEnv({
        AUTH_START_RATE_LIMITER: { limit },
      }),
    );

    expect(limit).toHaveBeenCalledTimes(1);
    expect(limit).toHaveBeenCalledWith({
      key: "chartscope-discord-start:client:unknown",
    });
  });
});

describe("Discord auth callback and session", () => {
  it("serves the browser callback page and accepts completion only by same-origin JSON POST", async () => {
    const callbackPage = await handleAuthRequest(
      new Request(`${origin}/auth/discord/callback`),
      authEnv(),
    );
    expect(callbackPage).toBeNull();
    await expect(
      authGateResponse(
        new Request(`${origin}/auth/discord/callback`),
        authEnv(),
      ),
    ).resolves.toBeNull();

    const methodRejected = await handleAuthRequest(
      new Request(`${origin}/auth/discord/complete`),
      authEnv(),
    );
    expect(methodRejected?.status).toBe(405);
    expect(methodRejected?.headers.get("allow")).toBe("POST");

    const start = await startLogin();
    const wrongOrigin = await handleAuthRequest(
      completionRequest(start, completionBody(start), {
        origin: "https://evil.example",
      }),
      authEnv(),
    );
    expect(wrongOrigin?.status).toBe(403);

    const wrongType = await handleAuthRequest(
      new Request(`${origin}/auth/discord/complete`, {
        body: JSON.stringify(completionBody(start)),
        headers: {
          "content-type": "text/plain",
          cookie: start.cookie,
          origin,
        },
        method: "POST",
      }),
      authEnv(),
    );
    expect(wrongType?.status).toBe(415);
  });

  it("rejects a state mismatch before contacting Discord", async () => {
    const start = await startLogin();
    const fetcher = vi.fn<typeof fetch>();
    const response = await handleAuthRequest(
      completionRequest(
        start,
        completionBody(start, { state: "x".repeat(43) }),
      ),
      authEnv(),
      { fetch: fetcher, now: () => start.nowMs + 1_000 },
    );

    expect(fetcher).not.toHaveBeenCalled();
    expect(response?.status).toBe(302);
    expect(response?.headers.get("location")).toBe(
      `${origin}/login?error=failed`,
    );
    expect(response?.headers.get("set-cookie")).toBeNull();
  });

  it("rejects malformed, broadened, or oversized completion bodies before contacting Discord", async () => {
    const start = await startLogin();
    const fetcher = vi.fn<typeof fetch>();
    const broadened = await handleAuthRequest(
      completionRequest(
        start,
        completionBody(start, { scope: "identify email" }),
      ),
      authEnv(),
      { fetch: fetcher, now: () => start.nowMs + 1_000 },
    );
    expect(broadened?.headers.get("location")).toBe(
      `${origin}/login?error=failed`,
    );

    const oversized = await handleAuthRequest(
      new Request(`${origin}/auth/discord/complete`, {
        body: JSON.stringify({ padding: "x".repeat(7000) }),
        headers: {
          "content-type": "application/json",
          cookie: start.cookie,
          origin,
        },
        method: "POST",
      }),
      authEnv(),
      { fetch: fetcher, now: () => start.nowMs + 1_000 },
    );
    expect(oversized?.status).toBe(413);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("stops reading a streamed completion body as soon as the byte limit is exceeded", async () => {
    const start = await startLogin();
    const fetcher = vi.fn<typeof fetch>();
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true;
      },
      start(controller) {
        controller.enqueue(new Uint8Array(4_096).fill(0x78));
        controller.enqueue(new Uint8Array(4_096).fill(0x78));
      },
    });
    const request = new Request(
      `${origin}/auth/discord/complete`,
      {
        body,
        duplex: "half",
        headers: {
          "content-type": "application/json",
          cookie: start.cookie,
          origin,
        },
        method: "POST",
      } as RequestInit & { duplex: "half" },
    );

    expect(request.headers.get("content-length")).toBeNull();
    const response = await handleAuthRequest(
      request,
      authEnv(),
      { fetch: fetcher, now: () => start.nowMs + 1_000 },
    );

    expect(response?.status).toBe(413);
    expect(cancelled).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("validates state before accepting a provider cancellation", async () => {
    const start = await startLogin();
    const fetcher = vi.fn<typeof fetch>();
    const mismatched = await handleAuthRequest(
      completionRequest(
        start,
        {
          error: "access_denied",
          state: "x".repeat(43),
        },
      ),
      authEnv(),
      { fetch: fetcher, now: () => start.nowMs + 1_000 },
    );
    expect(mismatched?.headers.get("location")).toBe(
      `${origin}/login?error=failed`,
    );
    expect(mismatched?.headers.get("set-cookie")).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();

    const cancelled = await handleAuthRequest(
      completionRequest(
        start,
        {
          error: "access_denied",
          state: start.location.searchParams.get("state") ?? "",
        },
      ),
      authEnv(),
      { fetch: fetcher, now: () => start.nowMs + 1_000 },
    );
    expect(cancelled?.headers.get("location")).toBe(
      `${origin}/login?error=cancelled`,
    );
    expect(cancelled?.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rate-limits a valid callback before any provider exchange", async () => {
    const start = await startLogin();
    const fetcher = vi.fn<typeof fetch>();
    const response = await handleAuthRequest(
      completionRequest(
        start,
        completionBody(start),
        {
          "cf-connecting-ip": "203.0.113.8",
        },
      ),
      authEnv({
        AUTH_CALLBACK_RATE_LIMITER: {
          limit: vi.fn(async () => ({ success: false })),
        },
      }),
      { fetch: fetcher, now: () => start.nowMs + 1_000 },
    );
    expect(response?.status).toBe(429);
    expect(response?.headers.get("retry-after")).toBe("60");
    expect(response?.headers.get("set-cookie")).toContain(
      "__Host-chartscope_oauth=;",
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("completes the allowlisted login through the D1 fallback used by Sites", async () => {
    const { database } = memoryD1();
    const env = authEnv({
      AUTH_CALLBACK_RATE_LIMITER: undefined,
      AUTH_START_RATE_LIMITER: undefined,
      DB: database,
    });
    const start = await startLogin(env);
    const fetcher = discordFetchFor({
      global_name: "Ao",
      id: allowedUserId,
    });
    const response = await handleAuthRequest(
      completionRequest(start, completionBody(start)),
      env,
      { fetch: fetcher, now: () => start.nowMs + 1_000 },
    );

    expect(response?.status).toBe(302);
    expect(response?.headers.get("location")).toBe(`${origin}/`);
    expect(response?.headers.get("set-cookie")).toContain(
      "__Host-chartscope_session=",
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("rejects an expired or tampered transaction without provider work", async () => {
    const start = await startLogin();
    const fetcher = vi.fn<typeof fetch>();
    const expired = await handleAuthRequest(
      completionRequest(start, completionBody(start)),
      authEnv(),
      {
        fetch: fetcher,
        now: () => start.nowMs + 5 * 60 * 1_000 + 1,
      },
    );
    expect(expired?.headers.get("location")).toBe(
      `${origin}/login?error=expired`,
    );
    expect(fetcher).not.toHaveBeenCalled();

    const tamperedCookie = `${start.cookie.slice(0, -1)}x`;
    const tampered = await handleAuthRequest(
      completionRequest(
        { ...start, cookie: tamperedCookie },
        completionBody(start),
      ),
      authEnv(),
      { fetch: fetcher, now: () => start.nowMs + 1_000 },
    );
    expect(tampered?.headers.get("location")).toBe(
      `${origin}/login?error=failed`,
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("maps provider failure to one generic error and clears the transaction", async () => {
    const start = await startLogin();
    const fetcher = vi.fn<typeof fetch>(async () =>
      new Response("provider detail must not escape", { status: 400 }),
    );
    const response = await handleAuthRequest(
      completionRequest(start, completionBody(start)),
      authEnv(),
      { fetch: fetcher, now: () => start.nowMs + 1_000 },
    );
    expect(response?.headers.get("location")).toBe(
      `${origin}/login?error=failed`,
    );
    expect(response?.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(await response?.text()).not.toContain("provider detail");
  });

  it("rejects an allowlisted identity token issued to another Discord application", async () => {
    const start = await startLogin();
    const fetcher = discordFetchFor(
      {
        global_name: "Ao",
        id: allowedUserId,
      },
      { applicationId: "999999999999999999" },
    );
    const response = await handleAuthRequest(
      completionRequest(start, completionBody(start)),
      authEnv(),
      { fetch: fetcher, now: () => start.nowMs + 1_000 },
    );

    expect(response?.headers.get("location")).toBe(
      `${origin}/login?error=failed`,
    );
    expect(response?.headers.getSetCookie().join("\n")).not.toContain(
      "__Host-chartscope_session=",
    );
  });

  it("rejects a token whose authorization is broader than the requested identify scope", async () => {
    const start = await startLogin();
    const fetcher = discordFetchFor(
      {
        global_name: "Ao",
        id: allowedUserId,
      },
      { scopes: ["identify", "email"] },
    );
    const response = await handleAuthRequest(
      completionRequest(start, completionBody(start)),
      authEnv(),
      { fetch: fetcher, now: () => start.nowMs + 1_000 },
    );

    expect(response?.headers.get("location")).toBe(
      `${origin}/login?error=failed`,
    );
  });

  it("issues a fresh signed session only to an allowlisted Discord ID", async () => {
    const { callback, env, fetcher, start } = await completeLogin({});

    expect(callback?.status).toBe(302);
    expect(callback?.headers.get("location")).toBe(`${origin}/`);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const setCookies = callback?.headers.getSetCookie() ?? [];
    expect(setCookies.join("\n")).toContain(
      "__Host-chartscope_session=",
    );
    expect(setCookies.join("\n")).toContain("HttpOnly");
    expect(setCookies.join("\n")).toContain("Secure");
    expect(setCookies.join("\n")).toContain("SameSite=Lax");

    const sessionCookie = cookiePair(
      setCookies.find((value) =>
        value.startsWith("__Host-chartscope_session="),
      ) ?? "",
    );
    const session = await readSession(
      new Request(`${origin}/`, {
        headers: { cookie: sessionCookie },
      }),
      env,
      start.nowMs + 2_000,
    );
    expect(session).toMatchObject({
      discordId: allowedUserId,
      displayName: "Ao",
    });
    expect(session?.csrf).toMatch(/^[A-Za-z0-9_-]{40,}$/u);

    const me = await handleAuthRequest(
      new Request(`${origin}/auth/me`, {
        headers: { cookie: sessionCookie },
      }),
      env,
      { now: () => start.nowMs + 2_000 },
    );
    expect(me?.status).toBe(200);
    await expect(me?.json()).resolves.toMatchObject({
      authenticated: true,
      csrfToken: session?.csrf,
      user: {
        discordId: allowedUserId,
        displayName: "Ao",
      },
    });
  });

  it("denies a valid Discord identity outside the exact allowlist", async () => {
    const { callback } = await completeLogin({ userId: "999999999999999999" });

    expect(callback?.status).toBe(302);
    expect(callback?.headers.get("location")).toBe(
      `${origin}/login?error=forbidden`,
    );
    expect(callback?.headers.getSetCookie().join("\n")).not.toContain(
      "__Host-chartscope_session=",
    );
  });
});

describe("application gate and logout", () => {
  it("keeps the exact public icon assets available before login", async () => {
    const iconPaths = [
      "/apple-touch-icon.png",
      "/chartscope-app-icon.png",
      "/chartscope-icon.png",
      "/favicon-32.png",
      "/icon-192.png",
      "/icon-512.png",
    ];

    const results = await Promise.all(
      iconPaths.map((pathname) =>
        authGateResponse(new Request(`${origin}${pathname}`), authEnv()),
      ),
    );

    expect(results).toEqual(iconPaths.map(() => null));
  });

  it("does not broaden public icon access to similar paths", async () => {
    const similarPaths = [
      "/favicon-32.png/extra",
      "/icon-512.png.evil",
      "/icons/icon-192.png",
    ];
    const results = await Promise.all(
      similarPaths.map((pathname) =>
        authGateResponse(new Request(`${origin}${pathname}`), authEnv()),
      ),
    );

    expect(
      results.map((response) => ({
        location: response?.headers.get("location"),
        status: response?.status,
      })),
    ).toEqual(
      similarPaths.map(() => ({
        location: `${origin}/login`,
        status: 302,
      })),
    );
  });

  it("keeps only immutable Next assets public", async () => {
    await expect(
      authGateResponse(
        new Request(`${origin}/_next/static/chunks/app.js`),
        authEnv(),
      ),
    ).resolves.toBeNull();

    const dynamicInternal = await authGateResponse(
      new Request(`${origin}/_next/image?url=%2Fprivate.png&w=640&q=75`),
      authEnv(),
    );
    expect(dynamicInternal?.status).toBe(302);
    expect(dynamicInternal?.headers.get("location")).toBe(`${origin}/login`);
  });

  it("redirects missing or tampered sessions and permits a valid one", async () => {
    const env = authEnv();
    const missing = await authGateResponse(
      new Request(`${origin}/comments`),
      env,
    );
    expect(missing?.status).toBe(302);
    expect(missing?.headers.get("location")).toBe(`${origin}/login`);

    const { callback, start } = await completeLogin({ env });
    const sessionCookie = cookiePair(
      callback?.headers
        .getSetCookie()
        .find((value) =>
          value.startsWith("__Host-chartscope_session="),
        ) ?? "",
    );
    const valid = await authGateResponse(
      new Request(`${origin}/comments`, {
        headers: { cookie: sessionCookie },
      }),
      env,
      start.nowMs + 2_000,
    );
    expect(valid).toBeNull();

    const tampered = await authGateResponse(
      new Request(`${origin}/comments`, {
        headers: { cookie: `${sessionCookie}x` },
      }),
      env,
      start.nowMs + 2_000,
    );
    expect(tampered?.status).toBe(302);

    const expired = await authGateResponse(
      new Request(`${origin}/comments`, {
        headers: { cookie: sessionCookie },
      }),
      env,
      start.nowMs + 12 * 60 * 60 * 1_000 + 2_000,
    );
    expect(expired?.status).toBe(302);
  });

  it("protects unknown auth paths instead of treating the namespace as public", async () => {
    const response = await authGateResponse(
      new Request(`${origin}/auth/private-future`),
      authEnv(),
    );
    expect(response?.status).toBe(302);
    expect(response?.headers.get("location")).toBe(`${origin}/login`);
  });

  it("rejects a request origin different from the configured public origin", async () => {
    const response = await authGateResponse(
      new Request("https://host-header.example/comments"),
      authEnv(),
    );
    expect(response?.status).toBe(503);
    expect(response?.headers.get("location")).toBeNull();
  });

  it("requires exact Origin and the session CSRF value to log out", async () => {
    const { callback, env, start } = await completeLogin({});
    const sessionCookie = cookiePair(
      callback?.headers
        .getSetCookie()
        .find((value) =>
          value.startsWith("__Host-chartscope_session="),
        ) ?? "",
    );
    const session = await readSession(
      new Request(`${origin}/`, {
        headers: { cookie: sessionCookie },
      }),
      env,
      start.nowMs + 2_000,
    );

    const rejected = await handleAuthRequest(
      new Request(`${origin}/auth/logout`, {
        method: "POST",
        headers: {
          cookie: sessionCookie,
          origin: "https://evil.example",
          "x-csrf-token": session?.csrf ?? "",
        },
      }),
      env,
      { now: () => start.nowMs + 2_000 },
    );
    expect(rejected?.status).toBe(403);

    const accepted = await handleAuthRequest(
      new Request(`${origin}/auth/logout`, {
        method: "POST",
        headers: {
          cookie: sessionCookie,
          origin,
          "x-csrf-token": session?.csrf ?? "",
        },
      }),
      env,
      { now: () => start.nowMs + 2_000 },
    );
    expect(accepted?.status).toBe(204);
    expect(accepted?.headers.get("set-cookie")).toContain(
      "__Host-chartscope_session=;",
    );
  });
});

describe("surface isolation and the stop switch", () => {
  const memberEnv = (overrides: Partial<ChartScopeAuthEnv> = {}) =>
    authEnv({
      CHARTSCOPE_ALLOWED_DISCORD_USER_IDS: undefined,
      CHARTSCOPE_MEMBER_ACCESS_MODE: "open",
      CHARTSCOPE_REQUIRED_GUILD_ID: "100000000000000011",
      CHARTSCOPE_SURFACE: "member",
      ...overrides,
    });

  function memberFetch(guilds: Array<{ id: string }>) {
    return vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === "https://discord.com/api/v10/oauth2/@me") {
        return Response.json({
          application: { id: clientId, name: "ChartScope" },
          expires: "2099-01-01T00:00:00.000000+00:00",
          scopes: ["identify", "guilds"],
          user: {
            avatar: null,
            global_name: "会員",
            id: "100000000000000002",
            username: "member",
          },
        });
      }
      if (url === "https://discord.com/api/v10/users/@me/guilds") {
        return Response.json(guilds);
      }
      throw new Error(`unexpected provider URL: ${url}`);
    });
  }

  async function memberLogin(env: ChartScopeAuthEnv) {
    const start = await startLogin(env);
    const callback = await handleAuthRequest(
      completionRequest(
        start,
        completionBody(start, { scope: "identify guilds" }),
      ),
      env,
      {
        fetch: memberFetch([{ id: "100000000000000011" }]),
        now: () => start.nowMs + 1_000,
      },
    );
    const setCookies = callback?.headers.getSetCookie?.() ?? [];
    const session = cookiePair(
      setCookies.find((value) =>
        value.startsWith("__Host-chartscope_member_session="),
      ) ?? "",
    );
    return { callback, session, start };
  }

  it("mints a member session under its own cookie name", async () => {
    const env = memberEnv();
    const { callback, session } = await memberLogin(env);

    expect(callback?.status).toBe(302);
    expect(session).toMatch(/^__Host-chartscope_member_session=/u);
  });

  it("refuses a member session on a surface it was not minted for", async () => {
    const env = memberEnv();
    const { session, start } = await memberLogin(env);
    // Same signing secret, same cookie value, different surface. The signed
    // payload itself carries the surface, so this cannot be replayed.
    const ownerEnv = authEnv({ CHARTSCOPE_SURFACE: "owner" });
    const replayed = session.replace(
      "__Host-chartscope_member_session=",
      "__Host-chartscope_session=",
    );

    await expect(
      readSession(
        new Request(`${origin}/`, { headers: { cookie: replayed } }),
        ownerEnv,
        start.nowMs + 60_000,
      ),
    ).resolves.toBeNull();
  });

  it("closing the surface refuses login with an honest reason", async () => {
    const env = memberEnv({ CHARTSCOPE_MEMBER_ACCESS_MODE: "closed" });
    const response = await handleAuthRequest(
      new Request(`${origin}/auth/discord/start`),
      env,
    );

    expect(response?.status).toBe(302);
    expect(response?.headers.get("location")).toBe(
      `${origin}/login?error=closed`,
    );
  });

  it("closing the surface also invalidates sessions already issued", async () => {
    const openEnv = memberEnv();
    const { session, start } = await memberLogin(openEnv);
    const at = start.nowMs + 60_000;
    const request = () =>
      new Request(`${origin}/`, { headers: { cookie: session } });

    await expect(readSession(request(), openEnv, at)).resolves.not.toBeNull();

    const closedEnv = memberEnv({ CHARTSCOPE_MEMBER_ACCESS_MODE: "closed" });
    await expect(readSession(request(), closedEnv, at)).resolves.toBeNull();
    const gated = await authGateResponse(request(), closedEnv, at);
    expect(gated?.status).toBe(302);
  });

  it("refuses a member whose account is not in the guild", async () => {
    const env = memberEnv();
    const start = await startLogin(env);
    const callback = await handleAuthRequest(
      completionRequest(
        start,
        completionBody(start, { scope: "identify guilds" }),
      ),
      env,
      { fetch: memberFetch([]), now: () => start.nowMs + 1_000 },
    );

    expect(callback?.headers.get("location")).toBe(
      `${origin}/login?error=forbidden`,
    );
    expect(callback?.headers.getSetCookie?.() ?? []).not.toContainEqual(
      expect.stringContaining("__Host-chartscope_member_session=e"),
    );
  });
});
