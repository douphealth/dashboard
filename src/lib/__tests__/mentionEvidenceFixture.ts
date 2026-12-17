import type { ArticleProof } from "../signals/model";

/** Test-only verified observation. A headline or a high confidence flag alone cannot qualify. */
export function verifiedBody(term: string): ArticleProof {
  return {
    outcome: "body",
    origin: "publisher",
    sentence: "Our review included " + term + ".",
    checkedAt: "2026-11-02T09:00:00Z",
    tone: "neutral",
    linked: null,
  };
}
