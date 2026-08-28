import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

// Stamps the service worker with a per-build version so a new deployment
// replaces the previous shell instead of stranding clients on a stale one.
function versionServiceWorker(): Plugin {
  return {
    name: "b1mu-version-service-worker",
    apply: "build",
    closeBundle() {
      const target = path.resolve(import.meta.dirname, "dist/sw.js");
      if (!existsSync(target)) {
        // Never mask a real build failure behind a post-processing error.
        this.warn("sw.js was not emitted; skipping version stamp");
        return;
      }
      const version = `${Date.now().toString(36)}-${process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "local"}`;
      writeFileSync(target, readFileSync(target, "utf8").replaceAll("__BUILD_VERSION__", version), "utf8");
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), versionServiceWorker()],
  resolve: {
    alias: [
      // The recovered client libs live in the engine package so their original
      // node:test suites still run against them unmodified. Aliasing the paths
      // lets LiveDraftOmega keep its original import and stay verbatim.
      {
        find: /^@\/lib\/(live-draft-view-model|live-draft-stream-state|sse-parser)\.mjs$/,
        replacement: path.resolve(import.meta.dirname, "../packages/engine/client/src/lib/$1.mjs"),
      },
      { find: "@", replacement: path.resolve(import.meta.dirname, "src") },
    ],
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
  },
});
