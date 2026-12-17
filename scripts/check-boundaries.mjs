#!/usr/bin/env node
// Import-boundary lint. The layering is the architecture: the core never learns vendor names,
// providers never touch devices, and nothing below apps/ knows about the CLI or Electron.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = new URL("..", import.meta.url).pathname;

/** Allowed bare imports per source tree (node:* builtins and relative imports are always fine). */
const RULES = {
  "packages/protocol/src": ["zod"],
  "packages/core/src": ["@jumpmaster/protocol", "zod", "smol-toml"],
  "packages/device/src": ["@jumpmaster/protocol", "playwright-core"],
  "packages/providers/src": ["@jumpmaster/protocol", "@anthropic-ai/sdk", "openai", "@google/genai", "zod"],
  "packages/bench/src": ["@jumpmaster/protocol", "@jumpmaster/core", "@jumpmaster/device", "@jumpmaster/providers"],
  "apps/desktop/src/main": ["@jumpmaster/protocol", "@jumpmaster/core", "@jumpmaster/device", "@jumpmaster/providers", "electron"],
  "apps/desktop/src/preload": ["electron"],
  // The page talks to the app only through the preload bridge.
  "apps/desktop/src/renderer": ["react", "react-dom"],
  "apps/cli/src": ["@jumpmaster/protocol", "@jumpmaster/core", "@jumpmaster/device", "@jumpmaster/providers", "@jumpmaster/bench", "commander"],
};

const IMPORT_RE = /(?:^|\s)(?:import|export)\s[^"'`]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|^\s*import\s*["']([^"']+)["']/gm;

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (/\.(ts|tsx|mts|js|mjs)$/.test(name)) yield p;
  }
}

const pkgOf = (spec) => (spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]);

let errors = 0;
for (const [tree, allowed] of Object.entries(RULES)) {
  for (const file of walk(join(root, tree))) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(IMPORT_RE)) {
      const spec = m[1] ?? m[2] ?? m[3];
      if (spec.startsWith(".") || spec.startsWith("node:")) continue;
      if (!allowed.includes(pkgOf(spec))) {
        errors++;
        console.error(`${relative(root, file)}: imports "${spec}", not allowed in ${tree} (allowed: ${allowed.join(", ") || "none"})`);
      }
    }
  }
}
if (errors) {
  console.error(`\n${errors} boundary violation(s). See docs/architecture.md.`);
  process.exit(1);
}
console.log("import boundaries ok");
