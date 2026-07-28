import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import { startStaticServer } from "./static-server.mjs";

const temporaryRoots = [];
const execFileAsync = promisify(execFile);

async function makeRoot() {
  const root = await mkdtemp(resolve(tmpdir(), "chartscope-server-test-"));
  temporaryRoots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) =>
      rm(root, { force: true, recursive: true }),
    ),
  );
});

describe("startStaticServer", () => {
  it("requires an explicit artifact directory", async () => {
    await expect(startStaticServer()).rejects.toThrow(
      "outputDirectory is required",
    );
  });

  it("rejects an empty index file", async () => {
    const root = await makeRoot();
    await writeFile(resolve(root, "index.html"), "");

    await expect(
      startStaticServer({ outputDirectory: root }),
    ).rejects.toThrow("non-empty regular index.html");
  });

  it("rejects an index directory", async () => {
    const root = await makeRoot();
    await mkdir(resolve(root, "index.html"));

    await expect(
      startStaticServer({ outputDirectory: root }),
    ).rejects.toThrow("non-empty regular index.html");
  });

  it("rejects a symbolic-link index", async () => {
    const root = await makeRoot();
    await writeFile(resolve(root, "outside.html"), "outside");
    await symlink(
      resolve(root, "outside.html"),
      resolve(root, "index.html"),
    );

    await expect(
      startStaticServer({ outputDirectory: root }),
    ).rejects.toThrow("Symbolic links are not allowed");
  });

  it("rejects a symbolic-link asset below a valid index", async () => {
    const root = await makeRoot();
    await writeFile(resolve(root, "index.html"), "ready");
    await writeFile(resolve(root, "outside.txt"), "outside");
    await mkdir(resolve(root, "assets"));
    await symlink(
      resolve(root, "outside.txt"),
      resolve(root, "assets", "linked.txt"),
    );

    await expect(
      startStaticServer({ outputDirectory: root }),
    ).rejects.toThrow("Symbolic links are not allowed");
  });

  it("rejects a symbolic-link ancestor directory", async () => {
    const root = await makeRoot();
    const outside = await makeRoot();
    await writeFile(resolve(root, "index.html"), "ready");
    await writeFile(resolve(outside, "external.js"), "must-not-load");
    await symlink(outside, resolve(root, "assets"));

    await expect(
      startStaticServer({ outputDirectory: root }),
    ).rejects.toThrow("Symbolic links are not allowed");
  });

  it("rejects a FIFO without blocking", async () => {
    const root = await makeRoot();
    await writeFile(resolve(root, "index.html"), "ready");
    await execFileAsync("/usr/bin/mkfifo", [resolve(root, "blocked.pipe")]);

    await expect(
      startStaticServer({ outputDirectory: root }),
    ).rejects.toThrow("Unsupported tree entry type");
  });

  it("serves one immutable snapshot while files change on disk", async () => {
    const root = await makeRoot();
    const indexPath = resolve(root, "index.html");
    await writeFile(indexPath, "generation-one");
    const server = await startStaticServer({ outputDirectory: root });

    try {
      await writeFile(indexPath, "generation-two");
      const response = await fetch(server.origin);
      expect(await response.text()).toBe("generation-one");
    } finally {
      await server.close();
    }
  });

  it("serves exported .html pages through clean URLs", async () => {
    const root = await makeRoot();
    await writeFile(resolve(root, "index.html"), "home");
    await writeFile(resolve(root, "login.html"), "login-screen");
    const server = await startStaticServer({ outputDirectory: root });

    try {
      const response = await fetch(`${server.origin}/login`);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("login-screen");
    } finally {
      await server.close();
    }
  });

  it("keeps the authenticated browser harness opt-in and CSRF-bound", async () => {
    const root = await makeRoot();
    await writeFile(resolve(root, "index.html"), "home");
    const plain = await startStaticServer({ outputDirectory: root });
    try {
      expect((await fetch(`${plain.origin}/auth/me`)).status).toBe(404);
    } finally {
      await plain.close();
    }

    const harness = await startStaticServer({
      authHarness: true,
      outputDirectory: root,
    });
    try {
      const me = await fetch(`${harness.origin}/auth/me`);
      expect(me.status).toBe(200);
      await expect(me.json()).resolves.toMatchObject({
        authenticated: true,
        user: { discordId: "100000000000000001" },
      });
      const rejected = await fetch(`${harness.origin}/auth/logout`, {
        method: "POST",
      });
      expect(rejected.status).toBe(403);
      const accepted = await fetch(`${harness.origin}/auth/logout`, {
        headers: { "x-csrf-token": "static-qa-csrf" },
        method: "POST",
      });
      expect(accepted.status).toBe(204);
    } finally {
      await harness.close();
    }
  });
});
