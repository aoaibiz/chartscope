import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { resolve } from "node:path";

function statsMatch(before, after) {
  return (
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.size === after.size &&
    before.mtimeMs === after.mtimeMs &&
    before.ctimeMs === after.ctimeMs
  );
}

function procChildPath(directoryHandle, entryName) {
  if (
    entryName.length === 0 ||
    entryName === "." ||
    entryName === ".." ||
    entryName.includes("/") ||
    entryName.includes("\0")
  ) {
    throw new Error(`Unsafe directory entry: ${JSON.stringify(entryName)}`);
  }
  return `/proc/self/fd/${directoryHandle.fd}/${entryName}`;
}

async function openNoFollow(path, label) {
  try {
    return await open(
      path,
      constants.O_RDONLY |
        constants.O_CLOEXEC |
        constants.O_NOFOLLOW |
        constants.O_NONBLOCK,
    );
  } catch (error) {
    if (error?.code === "ELOOP") {
      throw new Error(`Symbolic links are not allowed: ${label}`, {
        cause: error,
      });
    }
    throw error;
  }
}

export async function readSafeTree(rootDirectory, options = {}) {
  const resolvedRoot = resolve(rootDirectory);
  const rootHandle = await openNoFollow(resolvedRoot, resolvedRoot);

  try {
    const rootStats = await rootHandle.stat();
    if (!rootStats.isDirectory()) {
      throw new Error(`Tree root must be a real directory: ${resolvedRoot}`);
    }

    const directories = [];
    const files = [];

    async function walk(directoryHandle, relativeParts) {
      const before = await directoryHandle.stat();
      if (!before.isDirectory()) {
        throw new Error(
          `Tree entry must remain a directory: ${relativeParts.join("/")}`,
        );
      }

      const entries = await readdir(`/proc/self/fd/${directoryHandle.fd}`);
      entries.sort();
      for (const entry of entries) {
        const relativePath = [...relativeParts, entry].join("/");
        const entryHandle = await openNoFollow(
          procChildPath(directoryHandle, entry),
          relativePath,
        );
        try {
          const entryBefore = await entryHandle.stat();
          if (entryBefore.isDirectory()) {
            directories.push(relativePath);
            await walk(entryHandle, [...relativeParts, entry]);
            continue;
          }
          if (!entryBefore.isFile()) {
            throw new Error(`Unsupported tree entry type: ${relativePath}`);
          }

          const content = await entryHandle.readFile();
          const entryAfter = await entryHandle.stat();
          if (
            !statsMatch(entryBefore, entryAfter) ||
            content.byteLength !== entryAfter.size
          ) {
            throw new Error(
              `Tree entry changed while it was read: ${relativePath}`,
            );
          }
          if (options.sync === true) {
            await entryHandle.sync();
          }
          files.push({ content, path: relativePath });
        } finally {
          await entryHandle.close();
        }
      }

      if (options.sync === true) {
        await directoryHandle.sync();
      }
      const after = await directoryHandle.stat();
      if (!statsMatch(before, after)) {
        throw new Error(
          `Tree directory changed while it was read: ${relativeParts.join("/") || "."}`,
        );
      }
    }

    await walk(rootHandle, []);
    return { directories, files };
  } finally {
    await rootHandle.close();
  }
}
