import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const frontendRoot = new URL(".", import.meta.url);

export default defineConfig({
  resolve: {
    alias: [
      {
        find: "@darts-counter/shared",
        replacement: fileURLToPath(new URL("../shared/src/index.ts", frontendRoot)),
      },
      {
        find: /^@\//,
        replacement: fileURLToPath(new URL("./src/", frontendRoot)),
      },
    ],
  },
});
