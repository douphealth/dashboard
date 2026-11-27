import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { deploymentSummary, sameCommit } from "../buildInfo";

// OPS-6: the deployment line is readable on a phone, and says plainly when the
// live site's newest build failed or this tab runs an older version.

const build = {
  commit: "1fcad41aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  builtAt: "2026-11-27T08:00:00Z",
};
const serving = {
  name: "mission-control-21072026",
  commit: "1fcad41aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  checkedAt: "2026-11-27T09:00:00Z",
};

describe("deployment summary", () => {
  it("reports the running version even without Cloudflare data", () => {
    const s = deploymentSummary(build, null);
    expect(s.tone).toBe("ok");
    expect(s.lines[0]).toBe("This app: version 1fcad41, built 2026-11-27 08:00 UTC.");
  });
  it("says when the newest build failed and what still serves", () => {
    const s = deploymentSummary(build, {
      ...serving,
      health: "failing",
      latestCommit: "9e9e9e9e9",
    });
    expect(s.tone).toBe("bad");
    expect(s.lines[1]).toContain(
      "newest build of mission-control-21072026 (version 9e9e9e9) failed",
    );
    expect(s.lines[1]).toContain("still serves 1fcad41");
  });
  it("asks for a reload when this tab runs an older version", () => {
    const s = deploymentSummary(build, { ...serving, commit: "2b2b2b2b2b2b", health: "live" });
    expect(s.tone).toBe("warn");
    expect(s.lines[1]).toMatch(/Reload to get the live version/);
    expect(deploymentSummary(build, { ...serving, health: "live" }).tone).toBe("ok");
  });
  it("never guesses a version", () => {
    expect(deploymentSummary(null, null).tone).toBe("unknown");
    expect(sameCommit("1fcad41", "1fcad41ffff")).toBe(true);
    expect(sameCommit("1fca", "1fca")).toBe(false);
  });
  it("is shown in Settings, which phones can open", () => {
    const settings = readFileSync(
      resolve(import.meta.dirname, "../../pages/SettingsPage.tsx"),
      "utf8",
    );
    expect(settings).toContain("<DeploymentStatus />");
  });
});
