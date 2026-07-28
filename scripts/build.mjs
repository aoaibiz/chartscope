import { fileURLToPath } from "node:url";

import { buildNextStaticExport } from "./build-pipeline.mjs";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
await buildNextStaticExport(projectRoot);
process.stdout.write("Next static QA output prepared: out\n");
