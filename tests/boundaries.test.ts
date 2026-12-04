import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { builtinModules } from "node:module";
import { describe, expect, it } from "vitest";
import {
  SHARED,
  importSpecifiers,
  importsOf,
  integrations,
  root,
  sourceFiles,
} from "./helpers/integrations.js";

const peers = Object.keys(
  JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
    .peerDependencies ?? {},
);

/** The bare package a specifier names, such as "mongodb" or "@scope/name". */
function packageOf(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/** Why an import in `file` (inside `folder`) is not allowed, or undefined. */
function violation(folder: string, file: string, specifier: string) {
  if (specifier.startsWith(".")) {
    const target = relative(root, join(dirname(join(root, file)), specifier));
    const [top, area] = target.split("/");
    if ((top === folder || top === SHARED) && area === "src") return undefined;
    return `${file} imports ${specifier}, outside ${folder}/src and ${SHARED}/src`;
  }
  if (
    specifier.startsWith("node:") ||
    builtinModules.includes(specifier) ||
    peers.includes(packageOf(specifier))
  ) {
    return undefined;
  }
  return `${file} imports ${specifier}, which is not a peer dependency`;
}

describe("integration boundaries", () => {
  it.each(integrations())(
    "%s/src imports only its own code, shared code, Node built-ins and peer dependencies",
    (folder) => {
      const files = sourceFiles(folder);
      expect(files.length).toBeGreaterThan(0);
      const problems = files.flatMap((file) =>
        importsOf(file).flatMap((specifier) => {
          const reason = violation(folder, file, specifier);
          return reason ? [reason] : [];
        }),
      );
      expect(problems).toEqual([]);
    },
  );

  it("reads every import and re-export form", () => {
    expect(
      importSpecifiers(
        [
          'import a from "default";',
          'import type { B } from "type-only";',
          "import {",
          "  c,",
          "  type D,",
          '} from "multi-line";',
          'import * as e from "namespace";',
          'export { f } from "re-export";',
          'export * from "re-export-all";',
          'import "side-effect";',
          'const g = await import("dynamic");',
          'const text = "not from an import";',
        ].join("\n"),
      ),
    ).toEqual([
      "default",
      "type-only",
      "multi-line",
      "namespace",
      "re-export",
      "re-export-all",
      "side-effect",
      "dynamic",
    ]);
  });

  it.each([
    ["../../other-integration/src/index.js", "outside"],
    ["../tests/helpers/mongodb.js", "outside"],
    ["../examples/chat.js", "outside"],
    ["vitest", "not a peer dependency"],
  ])("rejects an import of %s", (specifier, reason) => {
    expect(
      violation("session-store", "session-store/src/store.ts", specifier),
    ).toContain(reason);
  });

  it.each([
    "./summary.js",
    "../../shared/src/version.js",
    "node:crypto",
    "mongodb",
    "@anthropic-ai/claude-agent-sdk",
  ])("allows an import of %s", (specifier) => {
    expect(
      violation("session-store", "session-store/src/store.ts", specifier),
    ).toBeUndefined();
  });
});
