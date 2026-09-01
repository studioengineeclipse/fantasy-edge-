import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
      const outputDirectory = path.resolve(import.meta.dirname, "dist");
      const target = path.join(outputDirectory, "sw.js");
      if (!existsSync(target)) {
        // Never mask a real build failure behind a post-processing error.
        this.warn("sw.js was not emitted; skipping version stamp");
        return;
      }
      const files: string[] = [];
      const visit = (directory: string) => {
        for (const entry of readdirSync(directory).sort()) {
          const absolute = path.join(directory, entry);
          if (statSync(absolute).isDirectory()) visit(absolute);
          else files.push(absolute);
        }
      };
      visit(outputDirectory);

      const identity = createHash("sha256");
      for (const file of files.sort()) {
        identity.update(path.relative(outputDirectory, file).split(path.sep).join("/"));
        identity.update("\0");
        identity.update(readFileSync(file));
        identity.update("\0");
      }
      const version = `content-${identity.digest("hex").slice(0, 16)}`;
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
