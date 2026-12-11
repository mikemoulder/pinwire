import { defineConfig, loadEnv, type Plugin } from "vite";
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

// Dev only: the card on-ramp session route, the same handler the Pages Function runs, with
// the key from the repository's .env.
function onrampRoute(): Plugin {
  return {
    name: "onramp-session",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith("/api/onramp/session")) return next();
        const { onrampSession } = await server.ssrLoadModule(resolve(__dirname, "server/onramp.ts"));
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
        const request = new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers, body: req.method === "POST" ? Buffer.concat(chunks) : undefined });
        const env = loadEnv("", resolve(__dirname, "../.."), ["CIRCLE_ONRAMP", "ONRAMP_"]);
        const out: Response = await onrampSession(request, env);
        res.statusCode = out.status;
        out.headers.forEach((v, k) => res.setHeader(k, v));
        res.end(await out.text());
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
        const { relay } = await server.ssrLoadModule(resolve(__dirname, "server/rpc-relay.ts"));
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
  plugins: [react(), directoryIndex(), demoWallet(), onrampRoute(), rpcRelay()],
  server: { host: "127.0.0.1", port: 5190, strictPort: true, fs: { allow: [resolve(__dirname, "../..")] } },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    assetsDir: "_app", // public/assets belongs to the design kit
    rollupOptions: { input: { verify: resolve(__dirname, "src/verify/index.html") } },
  },
  environments: { client: { define: { "process.env": {} } } },
});
