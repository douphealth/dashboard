import fs from "node:fs";
import path from "node:path";
import { loadEnv, defineConfig, searchForWorkspaceRoot } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import tsConfigPaths from "vite-tsconfig-paths";

const serverEnv = loadEnv(process.env.NODE_ENV ?? "development", process.cwd(), "");
Object.assign(process.env, serverEnv);

async function nitroPlugin() {
  const { nitro } = await import("nitro/vite");
  return nitro({
    preset: process.env.NITRO_PRESET || "cloudflare-pages",
    // Cloudflare reads bindings from the generated wrangler.json, so they live here (in the repo), not in the dashboard.
    cloudflare: {
      // Hashed JS/CSS must never wake the Pages Function. Nitro lists static files one by one
      // and truncates at 100 rules, which left the entry script and every stylesheet on the
      // Function; one wildcard keeps them all static. scripts/check-cloudflare-routes.mjs guards it.
      pages: { routes: { exclude: ["/assets/*"] } },
      wrangler: {
        // Morning email: settings + encrypted data snapshot, shared with workers/morning-briefing-cron.
        kv_namespaces: [{ binding: "MC_BRIEFING_KV", id: "b1ab1f285e494e43a7fcad1ec1b616a5" }],
      },
    },
  } as Parameters<typeof nitro>[0]);
}

// node_modules may be a symlink to a directory outside the project (sandbox
// installs live in /persist). Vite 8 refuses to load files outside the allowed
// roots, which breaks Nitro's dev entry, so allow the real install path too.
function realNodeModules(): string[] {
  try {
    return [fs.realpathSync(path.resolve(process.cwd(), "node_modules"))];
  } catch {
    return [];
  }
}

export default defineConfig({
  server: {
    // The managed development preview forwards this explicit host.
    allowedHosts: ["terminal.local"],
    fs: { allow: [searchForWorkspaceRoot(process.cwd()), ...realNodeModules()] },
  },
  plugins: [
    tanstackStart({ server: { entry: "server" } }),
    viteReact(),
    tailwindcss(),
    tsConfigPaths(),
    nitroPlugin(),
  ],
  resolve: {
    alias: {
      "@": path.resolve(process.cwd(), "src"),
      "entities/lib/decode.js": path.resolve(process.cwd(), "node_modules/entities/lib/decode.js"),
      "entities/lib/encode.js": path.resolve(process.cwd(), "node_modules/entities/lib/encode.js"),
      "entities/decode": path.resolve(process.cwd(), "node_modules/htmlparser2/node_modules/entities/decode.js"),
      "entities/escape": path.resolve(process.cwd(), "node_modules/htmlparser2/node_modules/entities/escape.js"),
      entities: path.resolve(process.cwd(), "node_modules/entities"),
    },
  },
});
