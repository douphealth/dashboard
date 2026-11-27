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
