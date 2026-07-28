// Deploy gate.
//
// `npm run deploy:owner` / `npm run deploy:member` go through here so a deploy
// cannot happen while the configuration still has placeholders, while a secret
// file is sitting in the tree, or while `out/` is older than the sources it is
// supposed to contain.

import { spawn } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const surface = process.argv[2];

function fail(message) {
  process.stderr.write(`deploy gate: ${message}\n`);
  process.exit(1);
}

// Only the member surface ships. The Worker code still supports a second
// surface, so this list is the one place to extend if one is ever added back.
const DEPLOYABLE_SURFACES = new Set(["member"]);

if (!DEPLOYABLE_SURFACES.has(surface)) {
  fail(
    `usage: node scripts/deploy-gate.mjs <${[...DEPLOYABLE_SURFACES].join("|")}>`,
  );
}

/** Strips line and block comments so a .jsonc file can be parsed. */
function stripJsonComments(source) {
  let out = "";
  let inString = false;
  let inLine = false;
  let inBlock = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];
    if (inLine) {
      if (char === "\n") {
        inLine = false;
        out += char;
      }
      continue;
    }
    if (inBlock) {
      if (char === "*" && next === "/") {
        inBlock = false;
        index += 1;
      }
      continue;
    }
    if (inString) {
      out += char;
      if (char === "\\") {
        out += next ?? "";
        index += 1;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === "/" && next === "/") {
      inLine = true;
      index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      inBlock = true;
      index += 1;
      continue;
    }
    out += char;
  }
  return out;
}

async function newestMtime(directory) {
  let newest = 0;
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      newest = Math.max(newest, await newestMtime(path));
    } else if (entry.isFile()) {
      newest = Math.max(newest, (await stat(path)).mtimeMs);
    }
  }
  return newest;
}

const configText = await readFile(
  resolve(projectRoot, "wrangler.jsonc"),
  "utf8",
);
let config;
try {
  config = JSON.parse(stripJsonComments(configText));
} catch (error) {
  fail(`wrangler.jsonc is not parseable: ${String(error)}`);
}

const environment = config.env?.[surface];
if (!environment) {
  fail(`wrangler.jsonc has no "${surface}" environment`);
}
const serialized = JSON.stringify(environment);
if (serialized.includes("REPLACE_")) {
  const placeholders = serialized.match(/REPLACE_[A-Z0-9_]+/gu) ?? [];
  fail(
    `the ${surface} environment still has placeholders: ${[...new Set(placeholders)].join(", ")}`,
  );
}
if (!Array.isArray(environment.routes) || environment.routes.length === 0) {
  fail(`the ${surface} environment has no route`);
}

// No secret file may exist in the tree at deploy time.
const rootEntries = await readdir(projectRoot);
const secretFiles = rootEntries.filter(
  (name) => name.startsWith(".env") || name.startsWith(".dev.vars"),
);
if (secretFiles.length > 0) {
  fail(`refusing to deploy with local secret files present: ${secretFiles.join(", ")}`);
}

// `out/` must exist and be newer than the sources it was built from.
let outMtime;
try {
  outMtime = await newestMtime(resolve(projectRoot, "out"));
} catch {
  fail("out/ is missing — run npm run build first");
}
const sourceMtime = Math.max(
  await newestMtime(resolve(projectRoot, "src")),
  await newestMtime(resolve(projectRoot, "public")),
);
if (sourceMtime > outMtime) {
  fail("out/ is older than src/ or public/ — run npm run build first");
}

process.stdout.write(
  `deploy gate: ${surface} passed (route ${environment.routes
    .map((route) => route.pattern)
    .join(", ")})\n`,
);

const child = spawn(
  process.execPath,
  [
    resolve(projectRoot, "node_modules/wrangler/bin/wrangler.js"),
    "deploy",
    "--env",
    surface,
  ],
  { cwd: projectRoot, stdio: "inherit" },
);
child.on("exit", (code) => process.exit(code ?? 1));
