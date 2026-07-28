import { fileURLToPath } from "node:url";

import {
  getOutputLockRoot,
  withOutputLock,
} from "./output-lock.mjs";
import { startStaticServer } from "./static-server.mjs";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));

const configuredPort = Number(process.env.CHARTSCOPE_PORT ?? 4173);
if (
  !Number.isInteger(configuredPort) ||
  configuredPort < 1 ||
  configuredPort > 65_535
) {
  throw new RangeError("CHARTSCOPE_PORT must be an integer from 1 to 65535.");
}

await withOutputLock({
  callback: async (authority) => {
    const lockedProjectRoot = getOutputLockRoot(
      authority,
      "shared",
      projectRoot,
    );
    const server = await startStaticServer({
      outputDirectory: `${lockedProjectRoot}/out`,
      port: configuredPort,
    });
    process.stdout.write(`ChartScope static export: ${server.origin}\n`);

    await new Promise((resolveClose) => {
      let closing = false;
      async function closeServer() {
        if (closing) {
          return;
        }
        closing = true;
        await server.close();
        resolveClose();
      }

      process.once("SIGINT", () => {
        void closeServer();
      });
      process.once("SIGTERM", () => {
        void closeServer();
      });
    });
  },
  mode: "shared",
  projectDirectory: projectRoot,
});
