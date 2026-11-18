import { defineConfig } from "vitest/config";

// Run from the package root with: bash interop/run.sh
export default defineConfig({
  test: {
    include: ["interop/**/*.test.ts"],
    globalSetup: ["interop/require-env.ts"],
  },
});
