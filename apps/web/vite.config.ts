/// <reference types="vitest/config" />
import tailwind from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { cpSync } from "node:fs";
import path from "node:path";

// pdf.js needs its decoders and fallback fonts next to the app; they come from the installed package, not a CDN.
const pdfjs = path.resolve(import.meta.dirname, "../../node_modules/pdfjs-dist");
const pdfAssets = { name: "pdf-assets", buildStart() { for (const d of ["cmaps", "standard_fonts", "wasm"]) cpSync(path.join(pdfjs, d), path.join(import.meta.dirname, "public/pdfjs", d), { recursive: true }); } };

export default defineConfig({
  plugins: [react(), tailwind(), pdfAssets],
  server: { port: 5173, strictPort: true, proxy: { "/api": `http://localhost:${process.env.API_PORT ?? 4000}` } },
  build: { chunkSizeWarningLimit: 900 },
  test: { environment: "jsdom", globals: true, setupFiles: "./test/setup.ts", include: ["test/**/*.test.tsx"] },
});
