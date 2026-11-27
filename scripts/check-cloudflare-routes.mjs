// Post-build check for the Cloudflare Pages output.
//
// Cloudflare runs the Pages Function for every path that `_routes.json` does
// not exclude. Nitro lists static files one by one and cuts the list at 100
// rules, so without an `/assets/*` rule most hashed JS and CSS files (including
// the entry script and every stylesheet) are served through the Function. That
// costs a Function invocation per file and adds cold-start latency to the
// render-blocking assets. Fail the build when that happens again.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const CLOUDFLARE_ROUTE_RULE_LIMIT = 100;

/** Returns a list of problems with a parsed `_routes.json`; empty when it is fine. */
export function cloudflareRoutesProblems(routes) {
  const problems = [];
  if (!routes || typeof routes !== "object") return ["_routes.json is not an object"];
  const include = Array.isArray(routes.include) ? routes.include : [];
  const exclude = Array.isArray(routes.exclude) ? routes.exclude : [];
  if (!exclude.includes("/assets/*")) {
    problems.push(
      "_routes.json does not exclude /assets/*, so hashed JS and CSS run through the Pages Function",
    );
  }
  const total = include.length + exclude.length;
  if (total > CLOUDFLARE_ROUTE_RULE_LIMIT) {
    problems.push(
      `_routes.json has ${total} rules; Cloudflare allows at most ${CLOUDFLARE_ROUTE_RULE_LIMIT}`,
    );
  }
  if (!include.length)
    problems.push("_routes.json includes no paths, so server functions would not run");
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const file = process.argv[2] || "dist/_routes.json";
  let routes;
  try {
    routes = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    console.error(`Could not read ${file}: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
  const problems = cloudflareRoutesProblems(routes);
  if (problems.length) {
    for (const problem of problems) console.error(`✗ ${problem}`);
    process.exit(1);
  }
  console.log(
    `✓ ${file}: ${routes.exclude.length} excludes, /assets/* served without the Pages Function`,
  );
}
