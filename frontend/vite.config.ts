import { defineConfig, transformWithOxc, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import fs from "node:fs";
import { fileURLToPath, URL } from "node:url";

const swEntry = fileURLToPath(new URL("./src/sw.ts", import.meta.url));
const htmlEntry = fileURLToPath(new URL("./index.html", import.meta.url));

function serviceWorkerDevPlugin(): Plugin {
  return {
    name: "hng-service-worker-dev",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url || req.url.split("?")[0] !== "/sw.js") return next();
        void (async () => {
          try {
            const source = await fs.promises.readFile(swEntry, "utf8");
            const output = await transformWithOxc(source, swEntry, { lang: "ts" });
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/javascript; charset=utf-8");
            res.setHeader("Cache-Control", "no-cache");
            res.end(output.code);
          } catch (error) {
            next(error);
          }
        })();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), serviceWorkerDevPlugin()],
  server: {
    proxy: {
      "/api": {
        target: process.env.VITE_API_PROXY || "http://localhost:3000",
        changeOrigin: true,
      },
    },
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  build: {
    chunkSizeWarningLimit: 800, // mediabunny's lazy video-encoder chunk is intentionally large.
    rollupOptions: {
      input: {
        main: htmlEntry,
        sw: swEntry,
      },
      output: {
        entryFileNames: (chunkInfo) =>
          chunkInfo.name === "sw" ? "sw.js" : "assets/[name]-[hash].js",
      },
    },
  },
});
