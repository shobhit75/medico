import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const root = import.meta.dirname;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      { find: "@", replacement: path.resolve(root, "./src") },
      { find: /^lucide-react$/, replacement: path.resolve(root, "./src/lib/lucide-react.tsx") },
      { find: "lucide-react-upstream", replacement: path.resolve(root, "./node_modules/lucide-react") },
      { find: /^recharts$/, replacement: path.resolve(root, "./src/lib/recharts.tsx") },
      { find: "recharts-upstream", replacement: path.resolve(root, "./node_modules/recharts") },
    ],
  },
  server: {
    port: 3000,
    proxy: { "/api": { target: "http://localhost:8001", changeOrigin: true } },
  },
});
