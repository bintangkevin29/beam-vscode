import type { ChatSummary, HistoryEntry } from "../protocol";
import { atCap, CAP_TITLE } from "./header-status";

export const UNTITLED = "Untitled chat";

export const entryTitle = (entry: Pick<HistoryEntry, "title">): string => entry.title?.trim() || UNTITLED;

const words = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean);

/** Keeps the chats whose title has every word of the query, in any order. An empty query keeps all. */
export function filterHistory(entries: HistoryEntry[], query: string): HistoryEntry[] {
  const needed = words(query);
  if (!needed.length) return entries;
  return entries.filter((entry) => {
    const title = entryTitle(entry).toLowerCase();
    return needed.every((word) => title.includes(word));
  });
}

/** The title cut into parts, with the parts that the query matches marked. */
export function titleParts(title: string, query: string): Array<{ text: string; match: boolean }> {
  const needed = words(query);
  if (!needed.length) return [{ text: title, match: false }];
  const pattern = new RegExp(`(${needed.sort((a, b) => b.length - a.length).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  // With a capture group, `split` puts the matches at the odd indexes. A match at the start or the end leaves an empty text next to it, so empty parts go only after the indexes are used.
  return title
    .split(pattern)
    .map((text, index) => ({ text, match: index % 2 === 1 }))
    .filter((part) => part.text);
}

const DAY = 86_400_000;

function startOfDay(time: number): number {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Whole calendar days between the chat's day and today, in the local time zone. `null` without a valid date. */
function daysAgo(iso: string | undefined, now: number): number | null {
  const time = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(time)) return null;
  return Math.max(0, Math.round((startOfDay(now) - startOfDay(time)) / DAY));
}

export interface HistoryGroup {
  label: string;
  entries: HistoryEntry[];
}

/** Today, Yesterday, the previous 7 days and Earlier. The order of the entries stays; a chat without a date goes to Earlier. */
export function groupHistory(entries: HistoryEntry[], now: number = Date.now()): HistoryGroup[] {
  const groups: HistoryGroup[] = [];
  for (const entry of entries) {
    const days = daysAgo(entry.updatedAt, now);
    const label = days === null ? "Earlier" : days === 0 ? "Today" : days === 1 ? "Yesterday" : days < 7 ? "Previous 7 days" : "Earlier";
    const group = groups.find((candidate) => candidate.label === label);
    if (group) group.entries.push(entry);
    else groups.push({ label, entries: [entry] });
  }
  return groups;
}

/** "now", "5m", "2h", "Yesterday", a weekday for the last week, then "Oct 21" (with the year for another year). Empty without a date. */
export function ageLabel(iso: string | undefined, now: number = Date.now()): string {
  const days = daysAgo(iso, now);
  if (days === null || !iso) return "";
  const time = Date.parse(iso);
  const minutes = Math.floor((now - time) / 60_000);
  if (days === 0) {
    if (minutes < 1) return "now";
    return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h`;
  }
  if (days === 1) return "Yesterday";
  const date = new Date(time);
  if (days < 7) return date.toLocaleDateString(undefined, { weekday: "short" });
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString(undefined, sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}

/** The open chat that has this history entry, from the live summaries, which are newer than the list. */
export function openChatOf(entry: Pick<HistoryEntry, "sessionId">, chats: ChatSummary[]): ChatSummary | undefined {
  return chats.find((chat) => chat.sessionId === entry.sessionId);
}

/** Why a click on this entry does nothing, or `null` when it works. An open chat only switches tabs. Any other chat needs a free tab; it loads in its own agent process, so other chats may work. */
export function historyBlock(entry: Pick<HistoryEntry, "sessionId" | "review">, chats: ChatSummary[]): string | null {
  // A review opens in a Prism tab, which has its own limit that the extension reports.
  if (entry.review || openChatOf(entry, chats)) return null;
  if (atCap(chats.length)) return CAP_TITLE;
  return null;
}
