import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadEnv, defineConfig, searchForWorkspaceRoot, type Plugin } from "vite";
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
    // Pinned so Workers runtime behaviour (including process.env population, from 2025-04-01)
    // changes only on purpose, not with the day of the build.
    compatibilityDate: "2026-11-01",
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

// Sources whose constants decide what the starter-catalog bootstrap seeds. Their hash lets
// src/lib/bootstrapGuard.ts skip the bootstrap on app opens when nothing it depends on
// changed. Development builds get no fingerprint, so the bootstrap runs on every open there.
const CATALOG_SOURCES = [
  "src/lib/portfolioBootstrap.ts",
  "src/lib/workspaceBootstrap.ts",
  "src/lib/appPortfolio.ts",
  "src/lib/repoCatalog.ts",
  "src/lib/watchTerms.ts",
  "src/lib/starterFeedSources.ts",
  "src/lib/bootstrapIdentity.ts",
  "src/lib/bootstrapPreferences.ts",
  "src/lib/bootstrapGuard.ts",
  "src/lib/intelligenceQuality.ts",
  "src/lib/intelligenceRunQuality.ts",
];
function catalogFingerprint(): string {
  const hash = crypto.createHash("sha256");
  for (const file of CATALOG_SOURCES) {
    hash.update(file);
    hash.update(fs.readFileSync(path.resolve(process.cwd(), file)));
  }
  return hash.digest("hex").slice(0, 24);
}

// Startup JavaScript budget: everything the browser must download (the client entry, the app
// shell and their static imports) before any page can render. The CI quality build (which sets
// MC_ENFORCE_STARTUP_BUDGET=1) fails when it grows past this, so new heavy imports land behind
// a lazy import instead of slowing every open. Every other build, including a Lovable publish
// and the Cloudflare Pages deploy, only warns: a size budget must never block a release.
// Measured at introduction: 45 files, about 1,126,000 bytes (it was 111 files before icons
// were grouped into one chunk); 42 files, about 1,023,000 bytes once the vault gate, data
// safety panels and app de-duplication left the shell.
const STARTUP_JS_BUDGET_BYTES = 1_200_000;
const STARTUP_JS_BUDGET_FILES = 60;
function startupBudgetPlugin(): Plugin {
  return {
    name: "mc-startup-budget",
    apply: "build",
    generateBundle(_options, bundle) {
      if (this.environment?.name !== "client") return;
      const chunks = new Map(
        Object.values(bundle).flatMap((file) =>
          file.type === "chunk" ? [[file.fileName, file] as const] : [],
        ),
      );
      const startup = new Set<string>();
      // The client entry, plus the app shell (route code is split, so the dashboard layout
      // arrives in its own chunk that every page needs first).
      const queue = [...chunks.values()]
        .filter(
          (chunk) =>
            chunk.isEntry ||
            chunk.moduleIds.some((id) => /[\\/]src[\\/]layouts[\\/]DashboardLayout\.tsx$/.test(id)),
        )
        .map((chunk) => chunk.fileName);
      while (queue.length) {
        const name = queue.pop()!;
        if (startup.has(name)) continue;
        startup.add(name);
        queue.push(...(chunks.get(name)?.imports ?? []));
      }
      const bytes = [...startup].reduce(
        (sum, name) => sum + Buffer.byteLength(chunks.get(name)?.code ?? ""),
        0,
      );
      const summary =
        `startup JS: ${startup.size} files, ${bytes} bytes ` +
        `(budget ${STARTUP_JS_BUDGET_FILES} files, ${STARTUP_JS_BUDGET_BYTES} bytes)`;
      // Only minified production builds are held to the budget (development builds are larger).
      const enforced =
        this.environment.config.mode === "production" &&
        this.environment.config.build.minify !== false;
      const failOnOverrun = process.env.MC_ENFORCE_STARTUP_BUDGET === "1";
      if (enforced && (bytes > STARTUP_JS_BUDGET_BYTES || startup.size > STARTUP_JS_BUDGET_FILES)) {
        if (failOnOverrun) this.error(`${summary}. Load new heavy modules lazily.`);
        this.warn(`${summary}. Over budget: load new heavy modules lazily.`);
        return;
      }
      this.info(summary);
    },
  };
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

export default defineConfig(({ command }) => ({
  define: {
    __MC_CATALOG_FINGERPRINT__: JSON.stringify(command === "build" ? catalogFingerprint() : ""),
  },
  server: {
    // The managed development preview forwards this explicit host.
    allowedHosts: ["terminal.local"],
    fs: { allow: [searchForWorkspaceRoot(process.cwd()), ...realNodeModules()] },
  },
  environments: {
    client: {
      build: {
        rolldownOptions: {
          output: {
            // lucide-react ships one tiny module per icon; one shared icons chunk replaces
            // about 76 sub-kilobyte requests on every cold open.
            codeSplitting: { groups: [{ name: "icons", test: /node_modules[\\/]lucide-react/ }] },
          },
        },
      },
    },
  },
  plugins: [
    startupBudgetPlugin(),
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
      "entities/decode": path.resolve(
        process.cwd(),
        "node_modules/htmlparser2/node_modules/entities/decode.js",
      ),
      "entities/escape": path.resolve(
        process.cwd(),
        "node_modules/htmlparser2/node_modules/entities/escape.js",
      ),
      entities: path.resolve(process.cwd(), "node_modules/entities"),
    },
  },
}));
