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
  build: {
    rolldownOptions: {
      output: {
        strictExecutionOrder: true,
        codeSplitting: {
          groups: [
            { name: "clerk-vendor", test: /node_modules[\\/]@clerk[\\/]/, priority: 30, maxSize: 260_000, entriesAware: true },
            { name: "react-vendor", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 20, maxSize: 220_000, entriesAware: true },
            { name: "vendor", test: /node_modules[\\/]/, priority: 10, maxSize: 260_000, entriesAware: true },
          ],
        },
      },
    },
  },
  server: {
    port: 3000,
    proxy: { "/api": { target: "http://localhost:8001", changeOrigin: true } },
  },
});
