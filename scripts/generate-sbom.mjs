// Writes a CycloneDX JSON SBOM of the runtime dependency tree from
// package-lock.json: the dependencies and peer dependencies (at the locked,
// tested versions) and everything they pull in; development tools are left out.
//   node scripts/generate-sbom.mjs [output]   (default sbom.json)
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const out = process.argv[2] ?? "sbom.json";
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const bom = JSON.parse(
  execFileSync(
    "npm",
    ["sbom", "--sbom-format", "cyclonedx", "--package-lock-only"],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  ),
);

const graph = new Map(bom.dependencies.map((d) => [d.ref, d.dependsOn ?? []]));
const roots = Object.keys({
  ...pkg.dependencies,
  ...pkg.peerDependencies,
}).map((name) => bom.components.find((c) => c.name === name)?.["bom-ref"]);
if (roots.includes(undefined)) {
  throw new Error("A runtime dependency is missing from package-lock.json");
}

const keep = new Set();
const queue = [...roots];
while (queue.length) {
  const ref = queue.pop();
  if (keep.has(ref)) continue;
  keep.add(ref);
  queue.push(...(graph.get(ref) ?? []));
}

const rootRef = bom.metadata.component["bom-ref"];
bom.components = bom.components.filter((c) => keep.has(c["bom-ref"]));
bom.dependencies = [
  { ref: rootRef, dependsOn: roots },
  ...bom.dependencies.filter((d) => keep.has(d.ref)),
];
if (!bom.components.length) throw new Error("The runtime SBOM is empty");
writeFileSync(out, JSON.stringify(bom, null, 2) + "\n");
console.log(`${out}: ${bom.components.length} runtime components`);
