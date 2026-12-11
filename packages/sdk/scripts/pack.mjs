// Builds a publishable copy of the SDK in dist/: compiled JavaScript and type declarations, a
// package.json that points at them and declares the runtime dependencies, the README and the
// licence. The workspace keeps importing the TypeScript source directly.
//   node scripts/pack.mjs && npm publish ./dist --access public
import { execSync } from "node:child_process";
import { copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const here = new URL("..", import.meta.url).pathname;
const root = JSON.parse(readFileSync(`${here}../../package.json`, "utf8"));
const pkg = JSON.parse(readFileSync(`${here}package.json`, "utf8"));
rmSync(`${here}dist`, { recursive: true, force: true });
execSync("npx tsc -p tsconfig.build.json", { cwd: here, stdio: "inherit" });

const dep = (name) => {
  const v = root.dependencies?.[name] ?? pkg.dependencies?.[name];
  if (!v) throw new Error(`no version for ${name}`);
  return v;
};
const out = {
  name: pkg.name,
  version: pkg.version,
  description: pkg.description,
  license: pkg.license,
  type: "module",
  main: "./lib/index.js",
  types: "./lib/index.d.ts",
  exports: { ".": { types: "./lib/index.d.ts", import: "./lib/index.js" } },
  files: ["lib", "src", "README.md", "LICENSE"],
  sideEffects: false,
  engines: { node: ">=20" },
  // morse-sdk pins exact @mysten minors, so @mysten/sui must match what it was built against
  dependencies: {
    "@arcadiasystems/morse-sdk": dep("@arcadiasystems/morse-sdk"),
    "@mysten/sui": dep("@mysten/sui").replace(/^\^/, ""),
    viem: dep("viem"),
  },
  repository: { type: "git", url: "git+https://github.com/mikemoulder/pinwire.git", directory: "packages/sdk" },
  homepage: "https://pinwire.pages.dev/docs/",
  keywords: ["walrus", "arc", "usdc", "morse", "payments", "fraud", "eip-3009", "sui"],
};
writeFileSync(`${here}dist/package.json`, JSON.stringify(out, null, 2) + "\n");
copyFileSync(`${here}README.md`, `${here}dist/README.md`);
copyFileSync(`${here}LICENSE`, `${here}dist/LICENSE`);
execSync(`cp -r ${here}src ${here}dist/src`);
// maps were written for dist/lib -> ../../src; in the package, src sits beside lib
execSync(`sed -i 's#"\\.\\./\\.\\./src/#"../src/#g' ${here}dist/lib/*.map`);
console.log(`dist ready: ${out.name}@${out.version}`);
