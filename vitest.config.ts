import { defineConfig } from "vitest/config";

// Package-wide tests live in tests/; each integration's in <integration>/tests/.
// <integration>/interop/ is reserved for local, uncommitted cross-language
// suites with their own config; they are never collected here.
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts", "*/tests/**/*.test.ts"],
    exclude: ["*/interop/**", "**/node_modules/**"],
  },
});
