import { createServerFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireCloudflareViewer } from "@/lib/cloudflareAccess.server";
import { readCloudflareRuntimeEnv } from "@/lib/cloudflareRuntimeEnv.server";

/** Owner-gated: public evidence for WordPress sites (version, PHP, HTTPS redirect, SEO tags, robots, sitemap). */
export const probeWordPressSites = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ urls: z.array(z.string().trim().min(3).max(300)).min(1).max(40) }).parse(d))
  .handler(async ({ data }) => {
    const env = await readCloudflareRuntimeEnv();
    await requireCloudflareViewer(getRequest(), env);
    setResponseHeader("Cache-Control", "private, no-store");
    const { probeSites } = await import("@/lib/wpProbe.server");
    return await probeSites(data.urls);
  });
