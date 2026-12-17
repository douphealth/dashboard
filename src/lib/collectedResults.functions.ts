import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireIntelligenceViewer } from "./intelligenceConfiguration.server";
import { collectedForApp } from "./backgroundJobs/pull.server";

/**
 * Results the email Worker collected while the app was closed (feeds, mentions, audience, site
 * health, Bing). Owner-gated like every intelligence function: Cloudflare Access or the owner
 * passcode. The app merges them with its own stable ids (backgroundJobs/applyCollected.ts).
 */
export const pullCollected = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ since: z.string().max(40).optional() }).parse(d ?? {}))
  .handler(async ({ data }) => {
    await requireIntelligenceViewer();
    const { readBriefingEnv } = await import("./morningBriefing.server");
    return collectedForApp(await readBriefingEnv(), data.since);
  });

/** Aggregate on the server. No profile secrets, full news bodies or reading history in this view. */
export const getSignalSummary = createServerFn({ method: "POST" }).handler(async () => {
  await requireIntelligenceViewer();
  const { readBriefingEnv } = await import("./morningBriefing.server");
  const { signalSummary } = await import("./signals/summary");
  const read = await collectedForApp(await readBriefingEnv());
  if (!read.available) return { warning: read.reason, checks: [], desk: undefined };
  return {
    ...signalSummary(read.bundle),
    warning:
      read.jobs.signals?.lastError ||
      (read.bundle.signals
        ? undefined
        : "No scheduled signal results yet. Check the Worker deployment, snapshot and provider connections."),
  };
});

/** Owner-initiated read on Pages, independent of Worker deployment. Bound costs to four
 * approved Search Console properties per call. Client cannot choose an API origin. */
export const refreshQuerySignals = createServerFn({ method: "POST" })
  .inputValidator((d) =>
    z
      .array(
        z.object({
          id: z
            .string()
            .min(1)
            .max(150)
            .regex(/^[\w.:-]+$/)
            .refine((id) => !Object.hasOwn(Object.prototype, id)),
          url: z.string().max(512).url(),
        }),
      )
      .min(1)
      .max(4)
      .parse(d),
  )
  .handler(async ({ data }) => {
    await requireIntelligenceViewer();
    const { readCloudflareRuntimeEnv } = await import("./cloudflareRuntimeEnv.server");
    const { properties, readQueries } = await import("./signals/google.server");
    const { problem, SourceError } = await import("./signals/http.server");
    const { bareHost, mapLimited } = await import("./intelligenceRunQuality");
    const env = await readCloudflareRuntimeEnv();
    const listing = properties(env);
    const now = new Date(),
      at = now.toISOString();
    return mapLimited(data, 2, async (site) => {
      const check = {
        provider: "Search Console · on demand",
        scope: "trends" as const,
        subject: bareHost(site.url),
        attempted: at,
      };
      try {
        const { results, partial } = await readQueries(site, await listing, now);
        return {
          id: site.id,
          results,
          check: { ...check, success: at, count: results.length, partial },
        };
      } catch (e) {
        return {
          id: site.id,
          results: undefined,
          check: {
            ...check,
            error: problem(e),
            retryAt: e instanceof SourceError ? e.retryAt : undefined,
          },
        };
      }
    });
  });
