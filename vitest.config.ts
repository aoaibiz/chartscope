import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      // Same `@/*` alias tsconfig.json declares. Without it, a Worker module
      // that imports `@/lib/...` cannot be unit-tested at all — which is how
      // src/worker/auth.ts silently lost its test coverage the moment it
      // started sharing code with the browser.
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["scripts/**/*.test.mjs", "src/**/*.test.ts"],
    // The icon pipeline runs sharp over six sizes twice; 5s is not enough on a
    // loaded machine, and a timeout there is noise, not a real failure.
    testTimeout: 30_000,
  },
});
