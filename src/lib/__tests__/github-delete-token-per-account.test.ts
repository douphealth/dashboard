import { describe, expect, it } from "vitest";
import { CLOUDFLARE_RUNTIME_KEYS } from "@/lib/cloudflareRuntimeEnv.server";
import { MANAGED_GITHUB_ACCOUNTS } from "@/lib/githubPrivateInventory.server";
import { githubDeleteTokenEnvName, githubDeleteTokenFor } from "@/lib/providerDelete.server";

const KEY_A = "ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const KEY_B = "ghp_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

describe("per-account GitHub delete keys", () => {
  it("names the setting after the account", () => {
    expect(githubDeleteTokenEnvName("papalexios001-wq")).toBe("GITHUB_DELETE_TOKEN_PAPALEXIOS001_WQ");
  });

  it("prefers the per-account key over the JSON list", () => {
    const env = {
      GITHUB_DELETE_TOKEN_PAPALEXIOS001_WQ: KEY_A,
      GITHUB_DELETE_TOKENS_JSON: JSON.stringify({ "papalexios001-wq": KEY_B }),
    };
    expect(githubDeleteTokenFor("papalexios001-wq", env)?.token).toBe(KEY_A);
  });

  it("never lends one account's key to another account", () => {
    expect(githubDeleteTokenFor("douphealth", { GITHUB_DELETE_TOKEN_PAPALEXIOS: KEY_A })).toBeNull();
  });

  it("the live site reads every connected account's key", () => {
    for (const owner of MANAGED_GITHUB_ACCOUNTS)
      expect(CLOUDFLARE_RUNTIME_KEYS).toContain(githubDeleteTokenEnvName(owner));
  });
});
