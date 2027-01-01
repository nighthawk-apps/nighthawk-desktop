// Runs every web unit test under src/web, in sorted order, and stops at the
// first failure. Tests are discovered by name (*.test.ts), so a branch adds a
// test by adding its file and no branch has to edit a shared list.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const webRoot = join(root, "src", "web");

function findTests(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...findTests(path));
    else if (entry.isFile() && entry.name.endsWith(".test.ts")) found.push(path);
  }
  return found;
}

const files = findTests(webRoot)
  .map((path) => relative(root, path))
  .sort();
if (files.length === 0) {
  console.error("no src/web/**/*.test.ts files found");
  process.exit(1);
}
for (const file of files) {
  const result = spawnSync(process.execPath, ["--experimental-strip-types", file], {
    stdio: "inherit",
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}
