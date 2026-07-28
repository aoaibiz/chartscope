import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { resolve } from "node:path";

import { readSafeTree } from "./safe-tree.mjs";

const outputLockFileDescriptor = 3;
const outputLockConflictExitCode = 73;
const capturedOutputCharacterLimit = 65_536;
const liveAuthorities = new WeakSet();
const authorityHandles = new WeakMap();
const localSecretPattern = /^(?:\.env|\.dev\.vars)(?:\..+)?$/u;

export function createBuildChildEnvironment(environment = process.env) {
  const safeEnvironment = {
    CI: "1",
    NEXT_TELEMETRY_DISABLED: "1",
    NODE_ENV: "production",
    NO_COLOR: "1",
  };
  for (const name of ["LANG", "LC_ALL", "LC_CTYPE", "PATH"]) {
    if (typeof environment[name] === "string") {
      safeEnvironment[name] = environment[name];
    }
  }
  return safeEnvironment;
}

export async function assertNoLocalSecretFilesWhileLocked(
  authority,
  projectDirectory,
) {
  const projectRoot = getOutputLockRoot(
    authority,
    "exclusive",
    projectDirectory,
  );
  const entries = await readdir(projectRoot);
  const secretFiles = entries.filter(
    (name) =>
      localSecretPattern.test(name) &&
      !name.endsWith(".example"),
  );
  for (const sourceDirectory of ["public", "src"]) {
    let tree;
    try {
      tree = await readSafeTree(
        `${projectRoot}/${sourceDirectory}`,
      );
    } catch (error) {
      if (error?.code === "ENOENT") {
        continue;
      }
      throw error;
    }
    secretFiles.push(
      ...tree.files
        .filter(
          ({ path }) => {
            const name = path.split("/").at(-1) ?? "";
            return (
              localSecretPattern.test(name) &&
              !name.endsWith(".example")
            );
          },
        )
        .map(({ path }) => `${sourceDirectory}/${path}`),
    );
  }
  if (secretFiles.length > 0) {
    throw new Error(
      "Local secret files are forbidden during the ChartScope build.",
    );
  }
}

function appendDiagnosticTail(current, chunk) {
  const combined = `${current}${chunk}`;
  return combined.length > capturedOutputCharacterLimit
    ? combined.slice(-capturedOutputCharacterLimit)
    : combined;
}

function waitForChild(child, captureOutput) {
  return new Promise((resolveChild, rejectChild) => {
    let stdout = "";
    let stderr = "";

    if (captureOutput) {
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        stdout = appendDiagnosticTail(stdout, chunk);
      });
      child.stderr.on("data", (chunk) => {
        stderr = appendDiagnosticTail(stderr, chunk);
      });
    }

    child.once("error", rejectChild);
    child.once("close", (code, signal) => {
      resolveChild({
        code,
        signal,
        stderr,
        stdout,
      });
    });
  });
}

function makeAuthority(mode, projectRoot, handle) {
  const authority = Object.freeze({ mode, projectRoot });
  liveAuthorities.add(authority);
  authorityHandles.set(authority, handle);
  return authority;
}

export function assertOutputLockAuthority(
  authority,
  expectedMode,
  projectDirectory,
) {
  const projectRoot = resolve(projectDirectory);
  if (
    !authority ||
    !liveAuthorities.has(authority) ||
    authority.mode !== expectedMode ||
    authority.projectRoot !== projectRoot ||
    !authorityHandles.has(authority)
  ) {
    throw new Error(
      `A live ${expectedMode} ChartScope output lock is required.`,
    );
  }
}

export function getOutputLockRoot(
  authority,
  expectedMode,
  projectDirectory,
) {
  assertOutputLockAuthority(
    authority,
    expectedMode,
    projectDirectory,
  );
  const handle = authorityHandles.get(authority);
  return `/proc/self/fd/${handle.fd}`;
}

export function getLockedCommandRoot(
  authority,
  expectedMode,
  projectDirectory,
) {
  assertOutputLockAuthority(
    authority,
    expectedMode,
    projectDirectory,
  );
  return `/proc/self/fd/${outputLockFileDescriptor}`;
}

export function startLockedCommand(
  authority,
  command,
  args = [],
  options = {},
) {
  assertOutputLockAuthority(
    authority,
    authority?.mode,
    authority?.projectRoot ?? "",
  );
  if (typeof command !== "string" || command.length === 0) {
    throw new TypeError("Locked command is required.");
  }

  const handle = authorityHandles.get(authority);
  const lockedCommandRoot = `/proc/self/fd/${outputLockFileDescriptor}`;
  const captureOutput = options.captureOutput ?? false;
  const standardIo = captureOutput
    ? ["ignore", "pipe", "pipe", handle.fd]
    : ["inherit", "inherit", "inherit", handle.fd];
  const child = spawn(command, args, {
    cwd: lockedCommandRoot,
    env: {
      ...(options.env ?? process.env),
      PWD: lockedCommandRoot,
    },
    stdio: standardIo,
  });
  return {
    child,
    completed: waitForChild(child, captureOutput),
  };
}

export async function runLockedCommand(
  authority,
  command,
  args = [],
  options = {},
) {
  return startLockedCommand(
    authority,
    command,
    args,
    options,
  ).completed;
}

export async function withOutputLock({
  callback,
  mode,
  projectDirectory,
}) {
  if (mode !== "exclusive" && mode !== "shared") {
    throw new TypeError("Output lock mode must be exclusive or shared.");
  }
  if (typeof callback !== "function") {
    throw new TypeError("Output lock callback is required.");
  }

  const projectRoot = resolve(projectDirectory);
  const rootHandle = await open(
    projectRoot,
    constants.O_RDONLY |
      constants.O_DIRECTORY |
      constants.O_CLOEXEC |
      constants.O_NOFOLLOW,
  );

  try {
    const lockChild = spawn(
      "/usr/bin/flock",
      [
        mode === "exclusive" ? "--exclusive" : "--shared",
        "--nonblock",
        "--conflict-exit-code",
        String(outputLockConflictExitCode),
        String(outputLockFileDescriptor),
      ],
      {
        cwd: `/proc/self/fd/${outputLockFileDescriptor}`,
        stdio: ["ignore", "pipe", "pipe", rootHandle.fd],
      },
    );
    const lockResult = await waitForChild(lockChild, true);
    if (lockResult.code === outputLockConflictExitCode) {
      throw new Error(
        `ChartScope output is busy; ${mode} lock was not acquired.`,
      );
    }
    if (lockResult.code !== 0) {
      const detail =
        lockResult.stderr.trim() || `exit ${lockResult.code ?? "unknown"}`;
      throw new Error(`Could not acquire ChartScope output lock: ${detail}`);
    }

    const authority = makeAuthority(mode, projectRoot, rootHandle);
    try {
      return await callback(authority);
    } finally {
      liveAuthorities.delete(authority);
      authorityHandles.delete(authority);
    }
  } finally {
    await rootHandle.close();
  }
}
