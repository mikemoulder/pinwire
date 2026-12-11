import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

// Brindlemoor Title & Escrow, the demo company that integrated Pinwire.
// public/ holds the company's static site; src/ holds two React pages:
//   /closing/  the page handed to the buyer at signing, with the QR code to follow the file
//   /pay/      Pay an invoice: the client's payment page, with Pinwire checking it through the SDK
//   /console/  the staff console. Its actions call the local API below, which holds the keys.

// Dev only: the console API. Private keys stay in .env on this machine and never reach the
// browser bundle; the built site shows the console read-only.
function consoleApi(): Plugin {
  return {
    name: "brindlemoor-console-api",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith("/api/")) return next();
        const { handle } = await server.ssrLoadModule(resolve(__dirname, "server/api.ts"));
        return handle(req, res, next);
      });
    },
  };
}

// Dev only: directory indexes the way Cloudflare Pages serves them.
function directoryIndex(): Plugin {
  return {
    name: "directory-index",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if ((req.url ?? "").split("?")[0] === "/") req.url = "/index.html";
        next();
      });
    },
  };
}

// The read-only Arc relay (server/rpc-relay.ts), the same code the Pages Function runs, so a
// browser that cannot reach Arc's RPC directly still reads the chain in dev.
function rpcRelay(): Plugin {
  return {
    name: "arc-rpc-relay",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const m = req.url?.match(/^\/rpc\/([a-z-]+)\/?$/);
        if (!m) return next();
        const { relay } = await server.ssrLoadModule(resolve(__dirname, "../site/server/rpc-relay.ts"));
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const request = new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: { "content-type": "application/json" }, body: req.method === "POST" ? Buffer.concat(chunks) : undefined });
        const out: Response = await relay(request, m[1]);
        res.statusCode = out.status;
        out.headers.forEach((v, k) => res.setHeader(k, v));
        res.end(await out.text());
      });
    },
  };
}

export default defineConfig({
  root: "src",
  publicDir: "../public",
  plugins: [react(), consoleApi(), directoryIndex(), rpcRelay()],
  server: { host: "127.0.0.1", port: 5180, strictPort: true, fs: { allow: [resolve(__dirname, "../..")] } },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    assetsDir: "_app",
    rollupOptions: {
      input: { console: resolve(__dirname, "src/console/index.html"), closing: resolve(__dirname, "src/closing/index.html"), pay: resolve(__dirname, "src/pay/index.html") },
    },
  },
  // Browser deps read process.env; stub it for the client only (a top-level define would
  // also blank the env of the SSR-loaded API module, which then has no keys).
  environments: { client: { define: { "process.env": {} } } },
});
