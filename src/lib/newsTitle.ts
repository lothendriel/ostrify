import type { NostrEvent } from "@nostrify/nostrify";

export function newsTitle(event: NostrEvent): string {
  const title = event.tags.find(([name]) => name === "title")?.[1]?.trim();
  if (title) return title;

  const firstLine = event.content.split(/\r?\n/).find((line) => line.trim())?.trim();
  if (!firstLine) return "Music update";
  return firstLine.length > 120 ? `${firstLine.slice(0, 117).trimEnd()}…` : firstLine;
}
