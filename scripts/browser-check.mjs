import { fileURLToPath } from "node:url";

import { buildNextStaticExportWhileLocked } from "./build-pipeline.mjs";
import { runBrowserChecks } from "./browser-suite.mjs";
import { getOutputLockRoot, withOutputLock } from "./output-lock.mjs";
import { startStaticServer } from "./static-server.mjs";

// The local browser gate always tests a freshly built static export served by
// the QA harness, so it can never accidentally grade a stale or remote build.
if (process.env.CHARTSCOPE_BASE_URL || process.env.CHARTSCOPE_DEPLOYED_URL) {
  throw new Error(
    "The local browser gate only tests a freshly built static QA export.",
  );
}

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const report = await withOutputLock({
  callback: async (authority) => {
    const lockedProjectRoot = getOutputLockRoot(
      authority,
      "exclusive",
      projectRoot,
    );

    await buildNextStaticExportWhileLocked(projectRoot, authority);
    process.stdout.write("Next static output prepared: out\n");
    const server = await startStaticServer({
      authHarness: true,
      outputDirectory: `${lockedProjectRoot}/out`,
    });

    try {
      return await runBrowserChecks({
        baseUrl: server.origin,
        evidenceSuffix: "",
      });
    } finally {
      await server.close();
    }
  },
  mode: "exclusive",
  projectDirectory: projectRoot,
});
process.stdout.write(`${JSON.stringify(report)}\n`);
