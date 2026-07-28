import { describe, expect, it } from "vitest";

import {
  KNOWN_SCOPES,
  scopeList,
  scopesAreRequestable,
  scopesEqual,
  SCOPE_GUILDS,
  SCOPE_IDENTIFY,
} from "./discord-scopes";

describe("the scope vocabulary", () => {
  it("is exactly the scopes ChartScope asks for", () => {
    expect([...KNOWN_SCOPES].sort()).toEqual(["guilds", "identify"]);
    expect(SCOPE_IDENTIFY).toBe("identify");
    expect(SCOPE_GUILDS).toBe("guilds");
  });
});

describe("scopeList", () => {
  it("sorts and de-duplicates", () => {
    expect(scopeList("guilds identify")).toEqual(["guilds", "identify"]);
    expect(scopeList("identify  guilds ")).toEqual(["guilds", "identify"]);
    expect(scopeList("")).toEqual([]);
  });
});

describe("scopesEqual", () => {
  it("ignores order and spacing", () => {
    expect(scopesEqual("identify guilds", "guilds identify")).toBe(true);
    expect(scopesEqual("identify", "identify")).toBe(true);
  });

  it("still refuses a broadened or narrowed set", () => {
    expect(scopesEqual("identify guilds", "identify")).toBe(false);
    expect(scopesEqual("identify", "identify guilds")).toBe(false);
    expect(scopesEqual("identify email", "identify")).toBe(false);
  });
});

describe("scopesAreRequestable", () => {
  // The browser check. It cannot know which scope THIS deployment asked for,
  // so it refuses anything outside the app's vocabulary and leaves the exact
  // equality check to the Worker.
  it.each(["identify", "identify guilds", "guilds identify"])(
    "accepts %s",
    (scope) => {
      expect(scopesAreRequestable(scope)).toBe(true);
    },
  );

  it.each([
    "",
    "email",
    "identify email",
    "identify bot",
    "guilds",
    "identify identify",
    "IDENTIFY",
  ])("rejects %s", (scope) => {
    expect(scopesAreRequestable(scope)).toBe(false);
  });
});
