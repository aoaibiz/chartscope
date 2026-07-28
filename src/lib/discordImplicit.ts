import { scopesAreRequestable } from "./discord-scopes";

export type DiscordImplicitCompletion =
  | {
      accessToken: string;
      // The scope string exactly as Discord returned it. It is forwarded
      // verbatim so the Worker can compare it against the scope THIS
      // deployment asked for; see src/lib/discord-scopes.ts.
      scope: string;
      state: string;
      tokenType: "Bearer";
    }
  | {
      error: string;
      state: string;
    };

const allowedLoginErrors = new Set([
  "cancelled",
  "closed",
  "expired",
  "failed",
  "forbidden",
  "unavailable",
]);

function hasExactParameterShape(
  parameters: URLSearchParams,
  allowed: ReadonlySet<string>,
  required: ReadonlySet<string>,
): boolean {
  const keys = [...parameters.keys()];
  return (
    keys.length === new Set(keys).size &&
    keys.every((key) => allowed.has(key)) &&
    [...required].every((key) => parameters.has(key))
  );
}

function validState(value: string): boolean {
  return /^[A-Za-z0-9_-]{40,128}$/u.test(value);
}

export function parseDiscordImplicitFragment(
  fragment: string,
): DiscordImplicitCompletion | null {
  if (!fragment.startsWith("#") || fragment.length > 8192) {
    return null;
  }
  const parameters = new URLSearchParams(fragment.slice(1));
  const state = parameters.get("state") ?? "";
  if (!validState(state)) {
    return null;
  }

  if (parameters.has("error")) {
    if (
      !hasExactParameterShape(
        parameters,
        new Set(["error", "error_description", "state"]),
        new Set(["error", "state"]),
      )
    ) {
      return null;
    }
    const error = parameters.get("error") ?? "";
    const description = parameters.get("error_description") ?? "";
    if (
      !/^[A-Za-z0-9_]{1,128}$/u.test(error) ||
      description.length > 512 ||
      /\p{Cc}/u.test(description)
    ) {
      return null;
    }
    return { error, state };
  }

  if (
    !hasExactParameterShape(
      parameters,
      new Set([
        "access_token",
        "expires_in",
        "scope",
        "state",
        "token_type",
      ]),
      new Set([
        "access_token",
        "expires_in",
        "scope",
        "state",
        "token_type",
      ]),
    )
  ) {
    return null;
  }
  const accessToken = parameters.get("access_token") ?? "";
  const expiresIn = parameters.get("expires_in") ?? "";
  const scope = parameters.get("scope") ?? "";
  if (
    accessToken.length === 0 ||
    accessToken.length > 4096 ||
    !/^[A-Za-z0-9._~-]+$/u.test(accessToken) ||
    parameters.get("token_type") !== "Bearer" ||
    scope.length > 256 ||
    !scopesAreRequestable(scope) ||
    !/^[1-9][0-9]{0,9}$/u.test(expiresIn)
  ) {
    return null;
  }
  return {
    accessToken,
    scope,
    state,
    tokenType: "Bearer",
  };
}

export function safeCompletionTarget(
  candidate: string,
  expectedOrigin: string,
): string | null {
  let target: URL;
  try {
    target = new URL(candidate);
  } catch {
    return null;
  }
  if (
    target.origin !== expectedOrigin ||
    target.username ||
    target.password ||
    target.hash
  ) {
    return null;
  }
  if (target.pathname === "/" && target.search === "") {
    return target.href;
  }
  if (
    target.pathname === "/login" &&
    target.searchParams.size === 1 &&
    allowedLoginErrors.has(target.searchParams.get("error") ?? "")
  ) {
    return target.href;
  }
  return null;
}
