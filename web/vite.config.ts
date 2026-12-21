import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import fs from "node:fs";
import path from "node:path";

const rootPkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../package.json"), "utf8")) as { version?: string };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __APP_VERSION__: JSON.stringify(rootPkg.version || "0.2.19"),
  },
  base: "./",
  build: {
    outDir: path.resolve(__dirname, "../dist/desktop-ui"),
    emptyOutDir: true,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("@codemirror") || id.includes("@lezer") || id.includes("@uiw/react-codemirror")) {
            return "vendor-codemirror";
          }
          if (id.includes("@xterm")) {
            return "vendor-xterm";
          }
          if (id.includes("highlight.js")) return "vendor-highlight";
          // Let Mermaid's dynamic imports split renderers by diagram type.
          if (
            id.includes("react-markdown") ||
            id.includes("remark-") ||
            id.includes("rehype-") ||
            id.includes("katex") ||
            id.includes("lowlight") ||
            id.includes("micromark") ||
            id.includes("mdast") ||
            id.includes("hast") ||
            id.includes("unist")
          ) {
            return "vendor-markdown";
          }
          if (id.includes("@xyflow") || /[\\/]node_modules[\\/]xyflow[\\/]/.test(id)) {
            return "vendor-xyflow";
          }
          if (id.includes("@radix-ui") || id.includes("lucide-react") || id.includes("sonner")) {
            return "vendor-ui";
          }
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler|zustand)[\\/]/.test(id)) {
            return "vendor-react";
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3847",
        ws: true,
      },
    },
  },
});
