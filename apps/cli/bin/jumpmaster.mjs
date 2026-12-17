#!/usr/bin/env node
// Jumpmaster CLI entry. The preview runs TypeScript sources directly (Node >= 22.18 strips types).
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(`Jumpmaster needs Node.js 22.18 or newer (found ${process.versions.node}).`);
  process.exit(1);
}
const { main } = await import("../src/main.ts");
process.exitCode = await main(process.argv);
