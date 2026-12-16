#!/usr/bin/env node
// Post-deploy verification for the morning briefing Worker.
// Reads the live cron triggers and the latest deployment from the Cloudflare API and
// fails unless they match the repository: the schedule in wrangler.toml and BUILD_SHA.
import { readFileSync } from "node:fs";

const token = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const worker = process.env.WORKER_NAME;
const config = process.env.WRANGLER_CONFIG;
const expectedSha = process.env.EXPECTED_SHA || "";
if (!token || !account || !worker || !config) {
  console.error("verify-worker-deploy: missing CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, WORKER_NAME or WRANGLER_CONFIG");
  process.exit(1);
}

function expectedCrons(toml) {
  const m = toml.match(/^\s*crons\s*=\s*\[([^\]]*)\]/m);
  if (!m) return [];
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1].trim()).sort();
}

async function cf(path) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.success === false) {
    throw new Error(`${path}: HTTP ${res.status} ${JSON.stringify(body.errors ?? body).slice(0, 300)}`);
  }
  return body.result;
}

const want = expectedCrons(readFileSync(config, "utf8"));
const schedules = await cf(`/workers/scripts/${worker}/schedules`);
const live = (schedules?.schedules ?? []).map((s) => String(s.cron).trim()).sort();
let ok = true;
if (JSON.stringify(live) !== JSON.stringify(want)) {
  console.error(`::error title=Cron mismatch::live=${JSON.stringify(live)} expected=${JSON.stringify(want)}`);
  ok = false;
} else console.log(`cron ok: ${live.join(", ")}`);

if (expectedSha) {
  const settings = await cf(`/workers/scripts/${worker}/settings`);
  const binding = (settings?.bindings ?? []).find((b) => b.name === "BUILD_SHA");
  if (!binding || binding.text !== expectedSha) {
    console.error(`::error title=Version mismatch::live BUILD_SHA=${binding?.text ?? "missing"} expected=${expectedSha}`);
    ok = false;
  } else console.log(`BUILD_SHA ok: ${expectedSha}`);
}
const summary = process.env.GITHUB_STEP_SUMMARY;
if (summary) {
  const { appendFileSync } = await import("node:fs");
  appendFileSync(summary, `### Worker verification: ${ok ? "PASSED" : "FAILED"}\n\n- cron: ${live.join(", ") || "none"}\n- expected: ${want.join(", ")}\n`);
}
process.exit(ok ? 0 : 1);
