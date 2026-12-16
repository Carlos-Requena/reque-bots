import { defineConfig } from "vite";

export default defineConfig({
  publicDir: false,
  ssr: { noExternal: true },
  build: {
    target: "node22",
    ssr: "../daemon/dist/server.js",
    outDir: "src-tauri/daemon-bundle",
    emptyOutDir: false,
    rolldownOptions: { output: { entryFileNames: "server.mjs", chunkFileNames: "[name]-[hash].mjs" } }
  }
});
