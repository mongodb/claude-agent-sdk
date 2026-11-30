import { execFile } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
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

/** Loads a specifier by package name in a fresh Node process; returns its export names. */
async function exportedNames(
  specifier: string,
  how: "import" | "require" = "import",
): Promise<string[]> {
  const load =
    how === "import"
      ? `await import(${JSON.stringify(specifier)})`
      : `require(${JSON.stringify(specifier)})`;
  const { stdout } = await inRoot(process.execPath, [
    `--input-type=${how === "import" ? "module" : "commonjs"}`,
    "-e",
    `(async () => console.log(JSON.stringify(Object.keys(${load}))))();`,
  ]);
  return JSON.parse(stdout);
}

type Pack = { name: string; files: Array<{ path: string }> };
let pack: Pack;

describe("published package", () => {
  // Packing from no build proves prepack builds before every pack and publish.
  beforeAll(async () => {
    rmSync(join(root, "dist"), { recursive: true, force: true });
    const { stdout } = await inRoot(npm, ["pack", "--dry-run", "--json"]);
    [pack] = JSON.parse(stdout) as [Pack];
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
        default: `./dist/${name}/src/index.js`,
      };
    }
    expect(manifest.exports).toEqual(expected);
  });

  it.each(integrations())("imports %s by package name", async (name) => {
    expect((await exportedNames(`${NAME}/${name}`)).length).toBeGreaterThan(0);
  });

  it.each(integrations())("requires %s by package name", async (name) => {
    expect(await exportedNames(`${NAME}/${name}`, "require")).toEqual(
      await exportedNames(`${NAME}/${name}`),
    );
  });

  it("exposes the store and its error from the session-store subpath", async () => {
    expect(await exportedNames(`${NAME}/session-store`)).toEqual([
      "EntryTooLargeError",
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

  it("is licensed Apache-2.0 and ships the license text", () => {
    expect(manifest.license).toBe("Apache-2.0");
    expect(readFileSync(join(root, "LICENSE"), "utf8")).toContain(
      "Apache License\n                           Version 2.0, January 2004",
    );
  });

  it("publishes only the integrations' built source, its types, the README and the license", async () => {
    expect(pack.name).toBe(NAME);
    const built = integrations()
      .flatMap(sourceFiles)
      .flatMap((file) => {
        const out = `dist/${file.replace(/\.ts$/, "")}`;
        return [`${out}.d.ts`, `${out}.js`];
      });
    expect(pack.files.map((f) => f.path).sort()).toEqual(
      ["LICENSE", "README.md", "package.json", ...built].sort(),
    );
  });
});
