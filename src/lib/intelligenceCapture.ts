import type { StreamItem, Task } from "./db";
import { canonicalWebUrl, normalizeIntelText } from "./intelligenceQuality";
import { stableBootstrapId } from "./bootstrapIdentity";

/** One durable capture identity per saved story; never invent a deadline or a factual conclusion. */
export function buildIntelligenceCapture(
  item: StreamItem,
  capturedAt = new Date().toISOString(),
  /** The website the mention's watch rule belongs to, so the task is filed under that site. */
  websiteId = "",
): Task {
  return {
    id: `intel-capture-${item.id}`,
    title: `Review: ${item.title}`.slice(0, 240),
    priority: "medium",
    status: "todo",
    dueDate: "",
    category: item.kind === "mention" ? "Brand mentions" : "Research",
    description: [
      `Source: ${item.url}`,
      `Publisher: ${item.source || "Not supplied"}`,
      `${item.dateBasis === "published" ? "Published" : "Discovered"}: ${item.publishedAt}`,
      item.matchedTerm ? `Watched identity: ${item.matchedTerm}` : undefined,
      item.verificationReason ? `Match evidence: ${item.verificationReason}` : undefined,
      item.summary,
      "Captured from intelligence for review. Publisher claims have not been independently fact-checked.",
    ]
      .filter(Boolean)
      .join("\n\n"),
    linkedProject: websiteId,
    subtasks: [],
    createdAt: capturedAt,
    inbox: true,
    area: "work",
    tags: ["intelligence", item.kind],
  };
}

/** Capture identity: kind, canonical URL and (for mentions) the watch rule's identity. */
export function captureIdentityOf(watchIdentities: ReadonlyMap<string, string>, item: StreamItem) {
  return JSON.stringify([
    item.kind,
    canonicalWebUrl(item.url),
    item.kind === "mention"
      ? watchIdentities.get(item.sourceId || "") ||
        item.sourceId ||
        normalizeIntelText(item.matchedTerm || "")
      : "",
  ]);
}

/** The task id a capture of this item uses on every device (the Mentions "Capture" action). */
export function captureTaskIdFor(item: StreamItem, watchIdentities: ReadonlyMap<string, string>) {
  return stableBootstrapId("intel-capture-v2", captureIdentityOf(watchIdentities, item));
}
