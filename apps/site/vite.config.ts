import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

// One static site for Cloudflare Pages: the landing and docs are plain files in public/,
// Pinwire Verify is a React page at /verify/. `vite build` writes all of it to dist/.

// Dev only: serve directory indexes from public/ the way Pages does ("/" and "/docs/").
function directoryIndex(): Plugin {
  return {
    name: "directory-index",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const path = (req.url ?? "").split("?")[0];
        if (path === "/" || path === "/docs/") req.url = path + "index.html";
        next();
      });
    },
  };
}

// Dev only: the local demo wallet. The buyer key stays in .env on this machine and is
// reached through the console API; the built site never has it and pays from the
// visitor's own wallet instead.
function demoWallet(): Plugin {
  return {
    name: "demo-wallet",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith("/api/demo/")) return next();
        const { handle } = await server.ssrLoadModule(resolve(__dirname, "../brindlemoor/server/api.ts"));
        return handle(req, res, next);
      });
    },
  };
}

export default defineConfig({
  root: "src",
  publicDir: "../public",
  plugins: [react(), directoryIndex(), demoWallet()],
  server: { host: "127.0.0.1", port: 5190, strictPort: true, fs: { allow: [resolve(__dirname, "../..")] } },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    assetsDir: "_app", // public/assets belongs to the design kit
    rollupOptions: { input: { verify: resolve(__dirname, "src/verify/index.html") } },
  },
  environments: { client: { define: { "process.env": {} } } },
});
