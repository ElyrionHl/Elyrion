import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@elyrion/sdk": fileURLToPath(new URL("../sdk/src/index.ts", import.meta.url)),
    },
  },
});
