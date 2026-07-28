import { resolve } from "node:path";

import {
  assertNoLocalSecretFilesWhileLocked,
  assertOutputLockAuthority,
  createBuildChildEnvironment,
  getLockedCommandRoot,
  runLockedCommand,
  withOutputLock,
} from "./output-lock.mjs";
import { verifyIconAssetsWhileLocked } from "./icon-assets.mjs";

export async function buildNextStaticExportWhileLocked(
  projectDirectory,
  authority,
) {
  const projectRoot = resolve(projectDirectory);
  assertOutputLockAuthority(authority, "exclusive", projectRoot);
  await assertNoLocalSecretFilesWhileLocked(authority, projectRoot);
  await verifyIconAssetsWhileLocked(projectRoot, authority);
  const lockedCommandRoot = getLockedCommandRoot(
    authority,
    "exclusive",
    projectRoot,
  );
  const nextCli = resolve(
    lockedCommandRoot,
    "node_modules/next/dist/bin/next",
  );

  const buildResult = await runLockedCommand(
    authority,
    process.execPath,
    [nextCli, "build"],
    { env: createBuildChildEnvironment() },
  );
  if (buildResult.code !== 0) {
    throw new Error(
      `Next production build failed (${buildResult.code ?? buildResult.signal ?? "unknown"}).`,
    );
  }
  return { outputDirectory: "out" };
}

export async function buildNextStaticExport(projectDirectory) {
  const projectRoot = resolve(projectDirectory);
  return withOutputLock({
    callback: (authority) =>
      buildNextStaticExportWhileLocked(projectRoot, authority),
    mode: "exclusive",
    projectDirectory: projectRoot,
  });
}
