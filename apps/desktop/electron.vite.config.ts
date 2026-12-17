import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

// The workspace packages are TypeScript sources: bundle them into the main process. Their
// third-party dependencies stay external and are loaded from node_modules at run time.
const workspace = ["@jumpmaster/protocol", "@jumpmaster/core", "@jumpmaster/device", "@jumpmaster/providers"];

export default defineConfig({
  main: {
    build: { externalizeDeps: { exclude: workspace } },
  },
  preload: {
    build: { rollupOptions: { output: { format: "cjs", entryFileNames: "[name].cjs" } } },
  },
  renderer: {
    root: resolve(import.meta.dirname, "src/renderer"),
    build: { rollupOptions: { input: resolve(import.meta.dirname, "src/renderer/index.html") } },
    plugins: [react()],
  },
});
