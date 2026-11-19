import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";

const run = promisify(execFile);
const root = fileURLToPath(new URL("..", import.meta.url));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

/** Runs a command in the package root, as an application would see it. */
const inRoot = (command: string, args: string[]) =>
  run(command, args, { cwd: root, maxBuffer: 4 * 1024 * 1024 });

describe("published package", () => {
  beforeAll(async () => {
    await inRoot(npm, ["run", "--silent", "build"]);
  }, 120_000);

  it("imports MongoDBSessionStore from @mongodb/claude-agent-sdk/session-store", async () => {
    const { stdout } = await inRoot(process.execPath, [
      "--input-type=module",
      "-e",
      `const m = await import("@mongodb/claude-agent-sdk/session-store");
       console.log(JSON.stringify({ keys: Object.keys(m), type: typeof m.MongoDBSessionStore }));`,
    ]);
    expect(JSON.parse(stdout)).toEqual({
      keys: ["MongoDBSessionStore"],
      type: "function",
    });
  });

  it("exposes nothing at the bare package name", async () => {
    await expect(
      inRoot(process.execPath, [
        "--input-type=module",
        "-e",
        'await import("@mongodb/claude-agent-sdk");',
      ]),
    ).rejects.toMatchObject({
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

  it("publishes only the built library, its types and the README", async () => {
    const { stdout } = await inRoot(npm, ["pack", "--dry-run", "--json"]);
    const [pack] = JSON.parse(stdout) as [
      { name: string; files: Array<{ path: string }> },
    ];
    expect(pack.name).toBe("@mongodb/claude-agent-sdk");
    expect(pack.files.map((f) => f.path).sort()).toEqual(
      [
        "README.md",
        "package.json",
        ...["index", "numbers", "store", "summary", "version"].flatMap(
          (name) => [
            `dist/session-store/${name}.d.ts`,
            `dist/session-store/${name}.js`,
          ],
        ),
      ].sort(),
    );
  });
});
