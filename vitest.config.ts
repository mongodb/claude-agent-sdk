import { defineConfig } from "vitest/config";

// Each integration's tests live in tests/<integration>/. Its interop/ folder
// is reserved for local, uncommitted cross-language suites with their own
// config; they are never collected here.
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/*/interop/**", "**/node_modules/**"],
  },
});
