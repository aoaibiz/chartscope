import { fileURLToPath } from "node:url";

import { buildIconAssetsWhileLocked } from "./icon-assets.mjs";
import { withOutputLock } from "./output-lock.mjs";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const hashes = await withOutputLock({
  callback: (authority) =>
    buildIconAssetsWhileLocked(projectRoot, authority),
  mode: "exclusive",
  projectDirectory: projectRoot,
});

process.stdout.write(
  `Built and verified ${Object.keys(hashes).length} ChartScope icon assets.\n`,
);
