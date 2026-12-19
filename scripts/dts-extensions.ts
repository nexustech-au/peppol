// Add .js to relative imports in emitted .d.ts files, so TypeScript can
// resolve them under Node's ESM rules ("type": "module").
// Usage, from a package folder: bun ../../scripts/dts-extensions.ts dist
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function walk(dir: string): void {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (name.endsWith(".d.ts")) {
      const text = readFileSync(path, "utf8").replace(
        /(from\s+["'])(\.{1,2}\/[^"']+?)(?<!\.js)(["'])/g,
        "$1$2.js$3",
      );
      writeFileSync(path, text);
    }
  }
}

walk(process.argv[2] ?? "dist");
