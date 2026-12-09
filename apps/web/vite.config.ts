import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// Mounts the local-only console/demo API into the dev server.
function pinwireApi(): Plugin {
  return {
    name: "pinwire-api",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith("/api/")) return next();
        const { handle } = await server.ssrLoadModule("/server/api.ts");
        return handle(req, res, next);
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), pinwireApi()],
  server: { host: "127.0.0.1", port: 5180 },
  define: { "process.env": {} },
});
