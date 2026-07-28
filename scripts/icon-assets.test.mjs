import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
  copyFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  buildIconAssetsWhileLocked,
  ICON_ASSET_OUTPUTS,
  verifyIconAssetsWhileLocked,
} from "./icon-assets.mjs";
import { withOutputLock } from "./output-lock.mjs";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const temporaryRoots = [];

async function makeFixture() {
  const root = await mkdtemp(join(tmpdir(), "chartscope-icon-assets-"));
  temporaryRoots.push(root);
  await mkdir(join(root, "design-assets"), { recursive: true });
  await mkdir(join(root, "public"), { recursive: true });
  await copyFile(
    join(projectRoot, "design-assets", "chartscope-icon-source.png"),
    join(root, "design-assets", "chartscope-icon-source.png"),
  );
  return root;
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) =>
      rm(root, { force: true, recursive: true }),
    ),
  );
});

describe("ChartScope icon assets", () => {
  it("builds a byte-stable set and rejects a stale published file", async () => {
    const root = await makeFixture();
    await withOutputLock({
      callback: (authority) =>
        buildIconAssetsWhileLocked(root, authority),
      mode: "exclusive",
      projectDirectory: root,
    });

    await expect(
      withOutputLock({
        callback: (authority) =>
          verifyIconAssetsWhileLocked(root, authority),
        mode: "shared",
        projectDirectory: root,
      }),
    ).resolves.toBeDefined();

    await writeFile(
      join(root, "public", "favicon-32.png"),
      Buffer.from("stale"),
    );
    await expect(
      withOutputLock({
        callback: (authority) =>
          verifyIconAssetsWhileLocked(root, authority),
        mode: "shared",
        projectDirectory: root,
      }),
    ).rejects.toThrow("favicon-32.png is stale or invalid");
  });

  it("rolls the complete set back when a later publish rename fails", async () => {
    const root = await makeFixture();
    const previous = new Map();
    for (const output of ICON_ASSET_OUTPUTS) {
      const content = Buffer.from(`previous-${output.filename}`);
      previous.set(output.filename, content);
      await writeFile(join(root, "public", output.filename), content);
    }

    let publishRenames = 0;
    await expect(
      withOutputLock({
        callback: (authority) =>
          buildIconAssetsWhileLocked(root, authority, {
            rename: async (source, destination) => {
              if (source.includes("/new-")) {
                publishRenames += 1;
                if (publishRenames === 2) {
                  throw new Error("injected second publish failure");
                }
              }
              await rename(source, destination);
            },
          }),
        mode: "exclusive",
        projectDirectory: root,
      }),
    ).rejects.toThrow("injected second publish failure");

    for (const output of ICON_ASSET_OUTPUTS) {
      await expect(
        readFile(join(root, "public", output.filename)),
      ).resolves.toEqual(previous.get(output.filename));
    }
    await expect(readdir(root)).resolves.not.toContainEqual(
      expect.stringContaining(".chartscope-icon-transaction-"),
    );
  });
});
