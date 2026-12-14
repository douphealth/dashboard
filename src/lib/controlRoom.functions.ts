import { createServerFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireCloudflareViewer } from "@/lib/cloudflareAccess.server";
import { readCloudflareRuntimeEnv } from "@/lib/cloudflareRuntimeEnv.server";

/**
 * Growth Control Room server functions. Every one is owner-gated (Cloudflare Access JWT or the
 * owner passcode) and read-only: none of them writes to GitHub, Index Engine, Hermes, WordPress or
 * any engine. Responses are never cached by intermediaries.
 */
const refresh = z.object({ force: z.boolean().optional() });

async function gate() {
  const env = await readCloudflareRuntimeEnv();
  await requireCloudflareViewer(getRequest(), env);
  setResponseHeader("Cache-Control", "private, no-store");
  return env;
}

export const getLaunchpadStatus = createServerFn({ method: "POST" })
  .inputValidator((d) => refresh.parse(d ?? {}))
  .handler(async ({ data }) => {
    const env = await gate();
    const { collectLaunchpadStatus } = await import("@/lib/controlRoom/github.server");
    return await collectLaunchpadStatus(env, { force: data.force });
  });

export const getDeploymentHealth = createServerFn({ method: "POST" })
  .inputValidator((d) => refresh.parse(d ?? {}))
  .handler(async ({ data }) => {
    await gate();
    const { collectDeploymentHealth } = await import("@/lib/controlRoom/health.server");
    return await collectDeploymentHealth({ force: data.force });
  });

export const getIndexEngineEvidence = createServerFn({ method: "POST" })
  .inputValidator((d) => refresh.parse(d ?? {}))
  .handler(async ({ data }) => {
    const env = await gate();
    const { collectIndexEngineEvidence } = await import("@/lib/controlRoom/indexEngine.server");
    return await collectIndexEngineEvidence(env, { force: data.force });
  });

export const getIndexEngineSite = createServerFn({ method: "POST" })
  .inputValidator((d) =>
    z
      .object({
        site: z
          .string()
          .trim()
          .toLowerCase()
          .regex(/^(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+$/),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const env = await gate();
    const { collectIndexEngineSite } = await import("@/lib/controlRoom/indexEngine.server");
    return await collectIndexEngineSite(env, data.site);
  });

export const getCoordinationState = createServerFn({ method: "POST" })
  .inputValidator((d) => refresh.parse(d ?? {}))
  .handler(async ({ data }) => {
    await gate();
    const { collectCoordination } = await import("@/lib/controlRoom/coordination.server");
    return await collectCoordination({ force: data.force });
  });

export const getHermesWorkspace = createServerFn({ method: "POST" })
  .inputValidator((d) => refresh.parse(d ?? {}))
  .handler(async ({ data }) => {
    const env = await gate();
    const { collectHermesWorkspace } = await import("@/lib/controlRoom/hermes.server");
    return await collectHermesWorkspace(env, { force: data.force });
  });
