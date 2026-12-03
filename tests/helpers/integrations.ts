import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** The package root. */
export const root = fileURLToPath(new URL("../..", import.meta.url));

/**
 * Code shared between integrations: compiled with them, never exported.
 * It does not exist yet; integrations may import from it once it does.
 */
export const SHARED = "shared";

/** Every integration: a top-level folder with src/index.ts, published at ./<name>. */
export function integrations(): string[] {
  return readdirSync(root)
    .filter(
      (name) =>
        name !== SHARED &&
        !name.startsWith(".") &&
        name !== "node_modules" &&
        existsSync(join(root, name, "src", "index.ts")),
    )
    .sort();
}

/** The library source files of one folder's src/, relative to the package root. */
export function sourceFiles(folder: string): string[] {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return walk(path);
      return path.endsWith(".ts") && !path.endsWith(".d.ts") ? [path] : [];
    });
  const src = join(root, folder, "src");
  return existsSync(src)
    ? walk(src)
        .map((path) => relative(root, path))
        .sort()
    : [];
}

/** The module specifiers TypeScript source text imports or re-exports. */
export function importSpecifiers(text: string): string[] {
  const pattern =
    /(?:^|[\s;])(?:import|export)\b[^"'`;]*?\bfrom\s*["']([^"']+)["']|(?:^|[\s;])import\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gm;
  return [...text.matchAll(pattern)].map((m) => m[1] ?? m[2] ?? m[3]);
}

/** The module specifiers a source file imports or re-exports. */
export function importsOf(file: string): string[] {
  return importSpecifiers(readFileSync(join(root, file), "utf8"));
}
