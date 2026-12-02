import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const buildVersion = String(Date.now());

function buildVersionPlugin(): Plugin {
  return {
    name: "build-version",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "build-version.json",
        source: JSON.stringify({ version: buildVersion }),
      });
    },
  };
}

export default defineConfig({
  plugins: [
    react({
      babel: {
        // Several legacy dashboard modules are intentionally larger than Babel's
        // 500 KB auto-compaction threshold. Choose the output mode explicitly so
        // Babel does not emit a deoptimisation warning for every dev-server run.
        generatorOpts: { compact: false },
      },
    }),
    buildVersionPlugin(),
  ],
  define: {
    __APP_BUILD_VERSION__: JSON.stringify(buildVersion),
  },
  build: {
    rollupOptions: {
      output: {
        /* Group stable libraries so a page change does not invalidate React,
           and so charts/PDF stay out of the first download. Icons stay with
           the page that uses them. */
        manualChunks(id) {
          const normalized = id.replace(/\\/g, "/");
          const marker = "/node_modules/";
          const at = normalized.lastIndexOf(marker);
          if (at < 0) return;
          const rest = normalized.slice(at + marker.length);
          const name = rest.startsWith("@") ? rest.split("/").slice(0, 2).join("/") : rest.split("/")[0];
          if (name === "react" || name === "react-dom" || name === "scheduler" || name === "react-router" || name === "react-router-dom") return "framework";
          if (name === "@reduxjs/toolkit" || name === "react-redux" || name === "immer" || name === "reselect") return "state";
          if (name === "recharts" || name.startsWith("d3-") || name === "victory-vendor" || name === "internmap") return "charts";
          if (name === "html2pdf.js" || name === "html2canvas" || name === "jspdf" || name === "canvg") return "pdf";
          if (name === "emoji-picker-react") return "emoji";
          if (name === "marked") return "markdown";
        },
      },
    },
    /* Content hashes are what let an old build and a new one coexist in one
       directory: a file name changes only when its bytes change, so the chunks
       an already-open tab is asking for keep resolving after a deploy. Named
       explicitly because the deployment depends on this, not on a default. */
    assetsDir: "assets",
    /* Safe here, and important that it stays true: the deploy script builds
       into a STAGING directory and copies assets into the live one. If a build
       were ever pointed straight at the live directory, this would empty it —
       which is exactly the bug this whole change exists to fix. See
       .github/workflows/deploy.yml. */
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
    allowedHosts: [
      "navigably-pulverisable-rosalia.ngrok-free.dev",
      ".ngrok-free.dev",
      ".trycloudflare.com"
    ],
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
      "/uploads": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
      "/socket.io": {
        target: "http://127.0.0.1:8000",
        ws: true,
      },
    },
  },
});
