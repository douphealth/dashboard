import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { CLOUDFLARE_RUNTIME_KEYS } from "../cloudflareRuntimeEnv.server";

/**
 * The live site runs on Cloudflare Pages, where server settings reach the code through
 * readCloudflareRuntimeEnv(), which returns only the keys it lists. A setting read
 * straight from process.env, or read from the runtime env without being listed, can
 * silently go missing there. This guard keeps every server setting on the one reader.
 */
const ROOT = join(process.cwd(), "src");
const READER = "src/lib/cloudflareRuntimeEnv.server.ts";
// Lovable-generated (may not be edited) and the build-time digest route other work removes.
const EXEMPT_FILES = [/^src\/integrations\/supabase\//, /^src\/routes\/api\/public\/digest\.ts$/, /^src\/routeTree\.gen\.ts$/];
// Build mode and browser build variables are not server settings; MC_BRIEFING_KV is a KV binding, not a string.
const EXEMPT_KEYS = [/^NODE_ENV$/, /^VITE_/, /^MC_BRIEFING_KV$/];
const listed = new Set(CLOUDFLARE_RUNTIME_KEYS);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "__tests__" ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}
const files = sourceFiles(ROOT)
  .map((path) => ({ path: relative(process.cwd(), path).replaceAll("\\", "/"), text: readFileSync(path, "utf8") }))
  .filter(({ path }) => path !== READER && !EXEMPT_FILES.some((re) => re.test(path)));
const exempt = (key: string) => EXEMPT_KEYS.some((re) => re.test(key));
const lineOf = (text: string, index: number) => text.slice(0, index).split("\n").length;

describe("server settings reach the live Pages site", () => {
  it("never reads a setting straight from process.env outside the runtime reader", () => {
    const problems: string[] = [];
    const direct = /process\.env(?:\.([A-Z][A-Z0-9_]*)|\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\])/g;
    for (const { path, text } of files) {
      for (const match of text.matchAll(direct)) {
        const key = match[1] || match[2];
        if (exempt(key)) continue;
        // Allowed: a reader value with process.env only as a fallback, e.g. `env.X ?? process.env.X`.
        const before = text.slice(Math.max(0, match.index! - 80), match.index);
        const fallback = new RegExp(`[\\w\\]\\)]\\??(?:\\.${key}|\\[["']${key}["']\\])\\s*(?:\\?\\?|\\|\\|)\\s*$`).test(before);
        if (fallback && listed.has(key)) continue;
        problems.push(`${path}:${lineOf(text, match.index!)} reads ${key} from process.env`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("lists every setting the server code reads from the runtime env", () => {
    const problems: string[] = [];
    const reads = [
      // env.X / runtime.X / environment["X"] on the values readCloudflareRuntimeEnv() returns
      /\b(?:env|runtime|runtimeEnv|environment)\??(?:\.([A-Z][A-Z0-9]*_[A-Z0-9_]+)\b|\[\s*["']([A-Z][A-Z0-9]*_[A-Z0-9_]+)["']\s*\])/g,
      // helpers that take the setting name, e.g. env("YOUTUBE_API_KEY", source)
      /\b(?:env|setting|secret|readSetting|readSecret)\(\s*["']([A-Z][A-Z0-9]*_[A-Z0-9_]+)["']/g,
    ];
    for (const { path, text } of files) {
      if (!/\.server\.ts$|\.functions\.ts$|^src\/routes\/api\//.test(path) && !text.includes("readCloudflareRuntimeEnv")) continue;
      for (const re of reads) {
        for (const match of text.matchAll(re)) {
          const key = match[1] || match[2];
          if (!key || exempt(key) || listed.has(key)) continue;
          problems.push(`${path}:${lineOf(text, match.index!)} reads ${key}, which ${READER} does not list`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it("pins the Pages compatibility date so runtime behaviour changes only on purpose", () => {
    const config = readFileSync(join(process.cwd(), "vite.config.ts"), "utf8");
    const pinned = config.match(/compatibilityDate:\s*["'](\d{4}-\d{2}-\d{2})["']/)?.[1];
    expect(pinned, "set compatibilityDate in the nitro options").toBeTruthy();
    // process.env is populated on Workers/Pages (nodejs_compat) only from 2025-04-01.
    expect(pinned! >= "2025-04-01").toBe(true);
  });
});
