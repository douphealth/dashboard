// PERF-5: the first section's code must start downloading while local storage
// opens (not after the loading splash), pages must stay out of the startup
// bundle, and icons must not arrive as dozens of tiny files.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const layout = readFileSync(resolve(root, "src/layouts/DashboardLayout.tsx"), "utf8");
const config = readFileSync(resolve(root, "vite.config.ts"), "utf8");

describe("startup critical path (PERF-5)", () => {
  it("loads every page lazily, including Google Tasks", () => {
    expect(layout).not.toMatch(/^import \w+ from "@\/pages\//m);
    expect(layout).toMatch(/"google-tasks": \(\) => import\("@\/pages\/GoogleTasksPage"\)/);
  });

  it("keeps the private vault gate and the data-safety panels out of the app shell", () => {
    // Only the credentials and family-vault sections use the gate and backup controls, and
    // the device-status recorder renders nothing; none of them may delay the first page.
    for (const module of ["PrivateVaultGate", "VaultBackupControls", "DataSafetyPanels"]) {
      expect(layout).not.toMatch(new RegExp(`^import [^;]+ from "@/components/${module}";`, "m"));
      expect(layout).toMatch(new RegExp(`import\\("@/components/${module}"\\)`));
    }
  });

  it("starts the first section's download at module load, honouring #section and ?section links", () => {
    const moduleScope = layout.slice(0, layout.indexOf("export default function DashboardLayout"));
    expect(moduleScope).toMatch(/sectionFromHash\(window\.location\.hash\)/);
    expect(moduleScope).toMatch(/searchParams\.get\("section"\)/);
    expect(moduleScope).toMatch(/void importer\(\)\.catch/);
  });

  it("groups icons into one chunk and enforces a startup bundle budget", () => {
    expect(config).toMatch(/codeSplitting:\s*\{\s*groups:\s*\[\s*\{\s*name:\s*"icons"/);
    expect(config).toMatch(/startupBudgetPlugin\(\)/);
    expect(config).toMatch(/STARTUP_JS_BUDGET_FILES = \d+/);
  });

  it("fails only the CI quality build on a budget overrun, never a Lovable publish or Pages deploy", () => {
    const plugin = config.slice(config.indexOf("function startupBudgetPlugin"));
    const body = plugin.slice(0, plugin.indexOf("\n}\n"));
    // An overrun fails the build only when CI asks for it; every other build warns.
    expect(body).toMatch(/process\.env\.MC_ENFORCE_STARTUP_BUDGET === "1"/);
    expect(body).toMatch(/this\.warn\(/);
    const failure = body.indexOf("this.error(");
    expect(failure).toBeGreaterThan(-1);
    const guard = body.lastIndexOf("if (", failure);
    expect(body.slice(guard, failure)).toMatch(/failOnOverrun/);
    expect(body).toMatch(/const failOnOverrun = process\.env\.MC_ENFORCE_STARTUP_BUDGET === "1"/);
    // CI holds pull requests and main to the budget (Application quality runs only
    // the browser checks, so the budget-enforced build lives in CI).
    const quality = readFileSync(resolve(root, ".github/workflows/ci.yml"), "utf8");
    expect(quality).toMatch(
      /- run: bun run build:cloudflare\n\s+env:\n\s+MC_ENFORCE_STARTUP_BUDGET: "1"/,
    );
    // The Pages-equivalent build check stays exactly like the deploy build.
    const pages = readFileSync(
      resolve(root, ".github/workflows/cloudflare-build-check.yml"),
      "utf8",
    );
    expect(pages).not.toMatch(/MC_ENFORCE_STARTUP_BUDGET/);
  });
});
