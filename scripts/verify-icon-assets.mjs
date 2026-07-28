import { fileURLToPath } from "node:url";

import { verifyIconAssetsWhileLocked } from "./icon-assets.mjs";
import { withOutputLock } from "./output-lock.mjs";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const hashes = await withOutputLock({
  callback: (authority) =>
    verifyIconAssetsWhileLocked(projectRoot, authority),
  mode: "shared",
  projectDirectory: projectRoot,
});

process.stdout.write(
  `Verified ${Object.keys(hashes).length} ChartScope icon assets.\n`,
);
