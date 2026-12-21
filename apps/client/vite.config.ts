import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tauri from "./src-tauri/tauri.conf.json" with { type: "json" };

export default defineConfig({
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(tauri.version) },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: "react", test: /node_modules\/(react|react-dom|scheduler)\// }]
        }
      }
    }
  }
});
