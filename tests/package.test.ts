import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";
import { integrations, root, sourceFiles } from "./helpers/integrations.js";

const run = promisify(execFile);
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const NAME = "@mongodb/claude-agent-sdk";
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

/** Runs a command in the package root, as an application would see it. */
const inRoot = (command: string, args: string[]) =>
  run(command, args, { cwd: root, maxBuffer: 4 * 1024 * 1024 });

/** Imports a specifier by package name in a fresh Node process; returns its export names. */
async function exportedNames(specifier: string): Promise<string[]> {
  const { stdout } = await inRoot(process.execPath, [
    "--input-type=module",
    "-e",
    `console.log(JSON.stringify(Object.keys(await import(${JSON.stringify(specifier)}))));`,
  ]);
  return JSON.parse(stdout);
}

describe("published package", () => {
  beforeAll(async () => {
    await inRoot(npm, ["run", "--silent", "build"]);
  }, 120_000);

  it("has one integration so far, session-store", () => {
    expect(integrations()).toEqual(["session-store"]);
  });

  it("exports every integration folder as a subpath, and nothing else", () => {
    const expected: Record<string, unknown> = {
      "./package.json": "./package.json",
    };
    for (const name of integrations()) {
      expected[`./${name}`] = {
        types: `./dist/${name}/src/index.d.ts`,
        import: `./dist/${name}/src/index.js`,
      };
    }
    expect(manifest.exports).toEqual(expected);
  });

  it.each(integrations())("imports %s by package name", async (name) => {
    expect((await exportedNames(`${NAME}/${name}`)).length).toBeGreaterThan(0);
  });

  it("exposes MongoDBSessionStore and only it from the session-store subpath", async () => {
    expect(await exportedNames(`${NAME}/session-store`)).toEqual([
      "MongoDBSessionStore",
    ]);
  });

  it("exposes nothing at the bare package name", async () => {
    await expect(exportedNames(NAME)).rejects.toMatchObject({
      stderr: expect.stringContaining("ERR_PACKAGE_PATH_NOT_EXPORTED"),
    });
  });

  it.each([
    ["nodenext", "nodenext"],
    ["node16", "node16"],
    ["esnext", "bundler"],
  ])(
    "typechecks an application import with module %s and resolution %s",
    async (module, resolution) => {
      await inRoot(process.execPath, [
        "node_modules/typescript/bin/tsc",
        "--ignoreConfig",
        "--noEmit",
        "--strict",
        "--skipLibCheck",
        "--module",
        module,
        "--moduleResolution",
        resolution,
        "--types",
        "node",
        "tests/fixtures/consumer.ts",
      ]);
    },
    60_000,
  );

  it("publishes only the integrations' built source, its types and the README", async () => {
    const { stdout } = await inRoot(npm, ["pack", "--dry-run", "--json"]);
    const [pack] = JSON.parse(stdout) as [
      { name: string; files: Array<{ path: string }> },
    ];
    expect(pack.name).toBe(NAME);
    const built = integrations()
      .flatMap(sourceFiles)
      .flatMap((file) => {
        const out = `dist/${file.replace(/\.ts$/, "")}`;
        return [`${out}.d.ts`, `${out}.js`];
      });
    expect(pack.files.map((f) => f.path).sort()).toEqual(
      ["README.md", "package.json", ...built].sort(),
    );
  });
});
