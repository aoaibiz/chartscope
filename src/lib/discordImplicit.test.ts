import { describe, expect, it } from "vitest";

import {
  parseDiscordImplicitFragment,
  safeCompletionTarget,
} from "./discordImplicit";

const state = "a".repeat(43);

function successFragment(scope: string): string {
  return (
    `#access_token=test-token_123&token_type=Bearer&expires_in=604800` +
    `&scope=${scope}&state=${state}`
  );
}

describe("parseDiscordImplicitFragment", () => {
  it("accepts the single-scope identify response", () => {
    expect(parseDiscordImplicitFragment(successFragment("identify"))).toEqual({
      accessToken: "test-token_123",
      scope: "identify",
      state,
      tokenType: "Bearer",
    });
  });

  // REGRESSION (2026-07-28). The member surface asks Discord for
  // `identify guilds`, so Discord returns `scope=identify+guilds` in the
  // fragment. The parser used to require exactly "identify" and returned null,
  // which sent every real guild member to /login?error=failed. Server-side
  // tests never caught it because they POST the completion directly, and the
  // browser gate intercepted /auth/discord/complete.
  it("accepts the member surface's identify+guilds response", () => {
    expect(
      parseDiscordImplicitFragment(successFragment("identify+guilds")),
    ).toEqual({
      accessToken: "test-token_123",
      scope: "identify guilds",
      state,
      tokenType: "Bearer",
    });
  });

  it("accepts the same scopes in any order and forwards them verbatim", () => {
    const parsed = parseDiscordImplicitFragment(
      successFragment("guilds%20identify"),
    );

    expect(parsed).toMatchObject({ scope: "guilds identify" });
  });

  it("accepts an exact provider cancellation without forwarding extra fields", () => {
    expect(
      parseDiscordImplicitFragment(
        `#error=access_denied&error_description=cancelled&state=${state}`,
      ),
    ).toEqual({ error: "access_denied", state });
  });

  it.each([
    ["a scope this app never requests", successFragment("identify%20email")],
    ["a scope this app never requests alone", successFragment("email")],
    ["a privileged scope", successFragment("identify%20bot")],
    ["a missing identify scope", successFragment("guilds")],
    ["an empty scope", successFragment("")],
    ["a repeated scope", successFragment("identify%20identify")],
  ])("rejects %s", (_label, fragment) => {
    expect(parseDiscordImplicitFragment(fragment)).toBeNull();
  });

  it.each([
    "",
    "#access_token=x&token_type=Bearer&scope=identify",
    `#access_token=x&access_token=y&token_type=Bearer&scope=identify&state=${state}`,
    `#access_token=x%0Ay&token_type=Bearer&scope=identify&state=${state}`,
    `#access_token=x&token_type=bearer&scope=identify&state=${state}`,
    `#error=access_denied&state=${state}&unexpected=value`,
  ])("rejects the malformed fragment %s", (fragment) => {
    expect(parseDiscordImplicitFragment(fragment)).toBeNull();
  });
});

describe("safeCompletionTarget", () => {
  it("allows only the same-origin app root or a known login error", () => {
    expect(
      safeCompletionTarget(
        "https://chartscope.example/",
        "https://chartscope.example",
      ),
    ).toBe("https://chartscope.example/");
    expect(
      safeCompletionTarget(
        "https://chartscope.example/login?error=forbidden",
        "https://chartscope.example",
      ),
    ).toBe("https://chartscope.example/login?error=forbidden");
  });

  // The paused surface answers /login?error=closed. If this target were not
  // allowed, the honest "we are not open yet" message would be replaced by the
  // generic failure message.
  it("allows the paused-surface error so the reason survives", () => {
    expect(
      safeCompletionTarget(
        "https://chartscope.example/login?error=closed",
        "https://chartscope.example",
      ),
    ).toBe("https://chartscope.example/login?error=closed");
  });

  it.each([
    "https://evil.example/",
    "https://chartscope.example/comments",
    "https://chartscope.example/login?next=https://evil.example",
    "https://chartscope.example/login?error=unknown_code",
    "javascript:alert(1)",
  ])("rejects an unsafe completion target", (target) => {
    expect(
      safeCompletionTarget(target, "https://chartscope.example"),
    ).toBeNull();
  });
});
