import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import sharp from "sharp";

import { getOutputLockRoot } from "./output-lock.mjs";

export const ICON_ASSET_OUTPUTS = Object.freeze([
  Object.freeze({ filename: "chartscope-icon.png", size: 1024 }),
  Object.freeze({ filename: "icon-512.png", size: 512 }),
  Object.freeze({ filename: "icon-192.png", size: 192 }),
  Object.freeze({ filename: "apple-touch-icon.png", size: 180 }),
  Object.freeze({ filename: "chartscope-app-icon.png", size: 128 }),
  Object.freeze({ filename: "favicon-32.png", size: 32 }),
]);

const roundedMask = Buffer.from(`
  <svg width="1024" height="1024" xmlns="http://www.w3.org/2000/svg">
    <rect x="3" y="3" width="1018" height="1018" rx="177" ry="177" fill="#fff"/>
  </svg>
`);

function digest(content) {
  return createHash("sha256").update(content).digest("hex");
}

async function requireRegularFile(path, label) {
  let stats;
  try {
    stats = await lstat(path);
  } catch (error) {
    if (error?.code === "ENOENT") {
      throw new Error(`${label} is missing.`, { cause: error });
    }
    throw error;
  }
  if (!stats.isFile()) {
    throw new Error(`${label} must be a regular file.`);
  }
}

async function readOptionalRegularFile(path, label) {
  try {
    const stats = await lstat(path);
    if (!stats.isFile()) {
      throw new Error(`${label} must be a regular file.`);
    }
    return await readFile(path);
  } catch (error) {
    if (error?.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

async function validateGeneratedAsset(output, content) {
  const image = sharp(content, { failOn: "error" });
  const [metadata, statistics] = await Promise.all([
    image.metadata(),
    image.stats(),
  ]);
  const alpha = statistics.channels[3];
  if (
    metadata.format !== "png" ||
    metadata.width !== output.size ||
    metadata.height !== output.size ||
    metadata.channels !== 4 ||
    metadata.hasAlpha !== true ||
    !alpha ||
    alpha.min !== 0 ||
    alpha.max !== 255
  ) {
    throw new Error(
      `Generated ${output.filename} failed its PNG size/alpha contract.`,
    );
  }
}

async function generateIconAssets(lockedRoot) {
  const sourcePath = join(
    lockedRoot,
    "design-assets",
    "chartscope-icon-source.png",
  );
  await requireRegularFile(sourcePath, "ChartScope icon source");

  const master = await sharp(sourcePath, { failOn: "error" })
    .resize(1024, 1024, { fit: "fill" })
    .composite([{ blend: "dest-in", input: roundedMask }])
    .png({ compressionLevel: 9 })
    .toBuffer();
  const generated = new Map();

  for (const output of ICON_ASSET_OUTPUTS) {
    const content =
      output.size === 1024
        ? master
        : await sharp(master, { failOn: "error" })
            .resize(output.size, output.size, {
              fit: "fill",
              kernel: sharp.kernel.lanczos3,
            })
            .png({ compressionLevel: 9 })
            .toBuffer();
    await validateGeneratedAsset(output, content);
    generated.set(output.filename, content);
  }

  return generated;
}

async function comparePublishedAssets(lockedRoot, generated) {
  const hashes = {};
  for (const output of ICON_ASSET_OUTPUTS) {
    const expected = generated.get(output.filename);
    const published = await readOptionalRegularFile(
      join(lockedRoot, "public", output.filename),
      `Published ${output.filename}`,
    );
    if (!published || !expected?.equals(published)) {
      throw new Error(
        `Published ${output.filename} is stale or invalid; run npm run icon:build.`,
      );
    }
    await validateGeneratedAsset(output, published);
    hashes[output.filename] = digest(published);
  }
  return hashes;
}

function lockedRootFor(authority, projectDirectory, expectedMode) {
  return getOutputLockRoot(authority, expectedMode, projectDirectory);
}

export async function verifyIconAssetsWhileLocked(
  projectDirectory,
  authority,
) {
  const mode = authority?.mode;
  if (mode !== "exclusive" && mode !== "shared") {
    throw new Error("A live ChartScope output lock is required.");
  }
  const lockedRoot = lockedRootFor(authority, projectDirectory, mode);
  const generated = await generateIconAssets(lockedRoot);
  return comparePublishedAssets(lockedRoot, generated);
}

export async function buildIconAssetsWhileLocked(
  projectDirectory,
  authority,
  options = {},
) {
  const lockedRoot = lockedRootFor(
    authority,
    projectDirectory,
    "exclusive",
  );
  const renameFile = options.rename ?? rename;
  if (typeof renameFile !== "function") {
    throw new TypeError("Icon publisher rename operation must be a function.");
  }

  const generated = await generateIconAssets(lockedRoot);
  const publicDirectory = join(lockedRoot, "public");
  await mkdir(publicDirectory, { recursive: true });
  const transactionDirectory = await mkdtemp(
    join(lockedRoot, ".chartscope-icon-transaction-"),
  );
  const previous = new Map();
  const published = [];
  let retainTransaction = false;

  try {
    for (const output of ICON_ASSET_OUTPUTS) {
      const targetPath = join(publicDirectory, output.filename);
      const previousContent = await readOptionalRegularFile(
        targetPath,
        `Published ${output.filename}`,
      );
      previous.set(output.filename, previousContent);
      await writeFile(
        join(transactionDirectory, `new-${output.filename}`),
        generated.get(output.filename),
        { flag: "wx", mode: 0o644 },
      );
      if (previousContent) {
        await writeFile(
          join(transactionDirectory, `old-${output.filename}`),
          previousContent,
          { flag: "wx", mode: 0o644 },
        );
      }
    }

    try {
      for (const output of ICON_ASSET_OUTPUTS) {
        await renameFile(
          join(transactionDirectory, `new-${output.filename}`),
          join(publicDirectory, output.filename),
        );
        published.push(output.filename);
      }
      return await comparePublishedAssets(lockedRoot, generated);
    } catch (publishError) {
      const rollbackErrors = [];
      for (const filename of published.reverse()) {
        try {
          const targetPath = join(publicDirectory, filename);
          if (previous.get(filename)) {
            await renameFile(
              join(transactionDirectory, `old-${filename}`),
              targetPath,
            );
          } else {
            await rm(targetPath, { force: true });
          }
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }
      if (rollbackErrors.length > 0) {
        retainTransaction = true;
        throw new AggregateError(
          [publishError, ...rollbackErrors],
          `ChartScope icon publish and rollback failed; recovery files remain at ${transactionDirectory}.`,
          { cause: publishError },
        );
      }
      throw publishError;
    }
  } finally {
    if (!retainTransaction) {
      await rm(transactionDirectory, { force: true, recursive: true });
    }
  }
}
