import { defineConfig } from "vitest/config";

// The TypeScript package's own suites. The optional Python interoperability
// suites in interop/ have their own config and are never collected here.
export default defineConfig({
  test: { include: ["tests/**/*.test.ts"] },
});
