import {
  mkdir,
  mkdtemp,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  assertNoLocalSecretFilesWhileLocked,
  createBuildChildEnvironment,
  runLockedCommand,
  startLockedCommand,
  withOutputLock,
} from "./output-lock.mjs";

const temporaryRoots = [];

async function makeRoot() {
  const root = await mkdtemp(resolve(tmpdir(), "chartscope-lock-test-"));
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

describe("withOutputLock", () => {
  it("passes only harmless values to production build children", () => {
    const environment = createBuildChildEnvironment({
      CLOUDFLARE_API_TOKEN: "must-not-pass",
      HOME: "/secret-home",
      LANG: "C.UTF-8",
      NEXT_PUBLIC_SECRET: "must-not-pass",
      PATH: "/safe/path",
    });

    expect(environment).toEqual({
      CI: "1",
      LANG: "C.UTF-8",
      NEXT_TELEMETRY_DISABLED: "1",
      NODE_ENV: "production",
      NO_COLOR: "1",
      PATH: "/safe/path",
    });
  });

  it("rejects local secret files before a production build", async () => {
    const root = await makeRoot();
    await writeFile(resolve(root, ".env.local"), "must-not-read");

    await expect(
      withOutputLock({
        callback: (authority) =>
          assertNoLocalSecretFilesWhileLocked(authority, root),
        mode: "exclusive",
        projectDirectory: root,
      }),
    ).rejects.toThrow("Local secret files are forbidden");
  });

  it("rejects ignored secret files nested in build source", async () => {
    const root = await makeRoot();
    await mkdir(resolve(root, "public"), { recursive: true });
    await writeFile(
      resolve(root, "public", ".dev.vars"),
      "must-not-publish",
    );

    await expect(
      withOutputLock({
        callback: (authority) =>
          assertNoLocalSecretFilesWhileLocked(authority, root),
        mode: "exclusive",
        projectDirectory: root,
      }),
    ).rejects.toThrow("Local secret files are forbidden");
  });

  it("passes the locked project-directory descriptor to child commands", async () => {
    const root = await makeRoot();

    const result = await withOutputLock({
      callback: (authority) =>
        runLockedCommand(
          authority,
          process.execPath,
          [
            "-e",
            "const { fstatSync } = require('node:fs'); process.stdout.write(String(fstatSync(3).isDirectory()));",
          ],
          { captureOutput: true },
        ),
      mode: "exclusive",
      projectDirectory: root,
    });

    expect(result.code).toBe(0);
    expect(result.stdout).toBe("true");
  });

  it("waits for output streams and retains only a bounded diagnostic tail", async () => {
    const root = await makeRoot();
    const expectedBytes = 512 * 1024;

    const result = await withOutputLock({
      callback: (authority) =>
        runLockedCommand(
          authority,
          process.execPath,
          [
            "-e",
            `process.stdout.write("x".repeat(${expectedBytes}));`,
          ],
          { captureOutput: true },
        ),
      mode: "exclusive",
      projectDirectory: root,
    });

    expect(result.code).toBe(0);
    expect(result.stdout).toHaveLength(65_536);
    expect(result.stdout).toBe("x".repeat(65_536));
  });

  it("cannot be split by deleting a lookalike lock file", async () => {
    const root = await makeRoot();
    const lookalike = resolve(root, ".dist-prepare.flock");

    await withOutputLock({
      callback: async () => {
        await writeFile(lookalike, "not the lock");
        await rm(lookalike);

        await expect(
          withOutputLock({
            callback: () => true,
            mode: "exclusive",
            projectDirectory: root,
          }),
        ).rejects.toThrow("exclusive lock was not acquired");
      },
      mode: "shared",
      projectDirectory: root,
    });

    await expect(
      withOutputLock({
        callback: () => true,
        mode: "exclusive",
        projectDirectory: root,
      }),
    ).resolves.toBe(true);
  });

  it("anchors child cwd to the locked directory after path rebinding", async () => {
    const root = await makeRoot();
    const movedRoot = `${root}-locked`;
    temporaryRoots.push(movedRoot);
    await writeFile(resolve(root, "marker.txt"), "locked-root");

    const result = await withOutputLock({
      callback: async (authority) => {
        await rename(root, movedRoot);
        await mkdir(root);
        await writeFile(resolve(root, "marker.txt"), "replacement-root");

        return runLockedCommand(
          authority,
          process.execPath,
          [
            "-e",
            "const { readFileSync } = require('node:fs'); process.stdout.write(readFileSync('marker.txt', 'utf8'));",
          ],
          { captureOutput: true },
        );
      },
      mode: "exclusive",
      projectDirectory: root,
    });

    expect(result.code).toBe(0);
    expect(result.stdout).toBe("locked-root");
  });

  it("keeps a shared lock until a started child exits", async () => {
    const root = await makeRoot();

    await withOutputLock({
      callback: async (authority) => {
        const started = startLockedCommand(
          authority,
          process.execPath,
          ["-e", "setTimeout(() => process.exit(0), 250);"],
          { captureOutput: true },
        );

        await expect(
          withOutputLock({
            callback: () => true,
            mode: "exclusive",
            projectDirectory: root,
          }),
        ).rejects.toThrow("exclusive lock was not acquired");

        const result = await started.completed;
        expect(result.code).toBe(0);
      },
      mode: "shared",
      projectDirectory: root,
    });

    await expect(
      withOutputLock({
        callback: () => true,
        mode: "exclusive",
        projectDirectory: root,
      }),
    ).resolves.toBe(true);
  });
});
