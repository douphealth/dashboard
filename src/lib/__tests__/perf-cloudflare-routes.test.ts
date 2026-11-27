// PERF-6: every hashed JS/CSS file must be served as a static asset, not
// through the Pages Function. Nitro truncates its per-file exclude list at 100
// rules, so the build config has to exclude `/assets/*` explicitly.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM build script without type declarations
import { cloudflareRoutesProblems } from "../../../scripts/check-cloudflare-routes.mjs";

const root = resolve(import.meta.dirname, "../../..");

describe("Cloudflare _routes.json (PERF-6)", () => {
  it("rejects nitro's truncated per-file list that leaves the entry JS and CSS on the Function", () => {
    const truncated = {
      version: 1,
      include: ["/*"],
      exclude: [
        "/build-info.json",
        "/favicon.ico",
        ...Array.from({ length: 97 }, (_, i) => `/assets/chunk-${i}.js`),
      ],
    };
    expect(cloudflareRoutesProblems(truncated).join("\n")).toMatch(/does not exclude \/assets\/\*/);
  });

  it("accepts an /assets/* exclude and rejects lists over Cloudflare's 100-rule limit", () => {
    expect(
      cloudflareRoutesProblems({
        version: 1,
        include: ["/*"],
        exclude: ["/assets/*", "/favicon.ico"],
      }),
    ).toEqual([]);
    const tooMany = {
      version: 1,
      include: ["/*"],
      exclude: ["/assets/*", ...Array.from({ length: 100 }, (_, i) => `/f${i}`)],
    };
    expect(cloudflareRoutesProblems(tooMany).join("\n")).toMatch(/at most 100/);
  });

  it("the Cloudflare build config excludes /assets/* from the Pages Function", () => {
    const config = readFileSync(resolve(root, "vite.config.ts"), "utf8");
    expect(config).toMatch(/pages:\s*\{\s*routes:\s*\{\s*exclude:\s*\[\s*["']\/assets\/\*["']/);
  });
});
