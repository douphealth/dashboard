import { describe, expect, it } from "vitest";
import { containsExactPhrase, queryRelevance, titleSimilarity } from "../intelligenceQuality";

describe("research relevance handles plurals and function words (TR-4)", () => {
  it.each([
    ["running shoes reviews", "Running shoe review: the 10 best trainers of 2026"],
    ["how to grow tomatoes in pots", "Growing tomatoes in containers: a beginner's guide"],
    ["mouse traps", "The best mouse trap of 2026"],
    ["AI Overviews", "Google expands AI Overview to more countries"],
  ])("keeps %s -> %s above the 40 threshold", (query, title) => {
    expect(queryRelevance(query, title)).toBeGreaterThanOrEqual(40);
  });

  it("still rejects unrelated headlines", () => {
    expect(queryRelevance("seo tools", "Seoul weather warning issued")).toBeLessThan(25);
    expect(
      queryRelevance("how to grow tomatoes in pots", "How to fix a leaking tap in minutes"),
    ).toBeLessThan(25);
  });

  it("leaves identity matching and title similarity unchanged", () => {
    expect(containsExactPhrase("Running shoe review", "running shoes")).toBe(false);
    expect(
      titleSimilarity("Google ranking update rolls out", "Google rankings updates roll out"),
    ).toBeLessThan(0.56);
  });
});
