import type { EditChangeInfo, FileChangeInfo, QuestionAnswer, QuestionInfo, ToolInfo } from "../protocol";
import type { IconName } from "./icons";
import type { ActivityItem, Item, SubagentItem } from "./state";
import { relativeTo, type PlanModel } from "./util";

/** What a tool call's `status` means for the marks: `running` is `pending` or `in_progress`, `cancelled` is a status that the reducer sets when a turn ends before the call did, and any other status that is not `failed` counts as done. */
export type ToolPhase = "running" | "done" | "failed" | "cancelled";

export function toolPhase(status: string): ToolPhase {
  if (status === "pending" || status === "in_progress") return "running";
  if (status === "cancelled") return "cancelled";
  return status === "failed" ? "failed" : "done";
}

export type ShellState = "running" | "background" | "passed" | "failed" | "cancelled";

/** The CLI marks a command that exits with a non-zero code as `completed` with the detail `exit code N`, so the detail counts as a failure too. A background shell's own status wins over its completed tool call. */
export function shellState(tool: Pick<ToolInfo, "status" | "detail" | "background">): ShellState {
  if (tool.background === "running") return "background";
  if (tool.background === "aborted") return "cancelled";
  if (tool.background === "failed") return "failed";
  const phase = toolPhase(tool.status);
  if (phase === "running" || phase === "cancelled") return phase;
  return phase === "failed" || /^exit code \d+/.test(tool.detail ?? "") ? "failed" : "passed";
}

export function outputLineCount(output: string): number {
  return output.split("\n").length;
}

/** Removes the escape sequences that a program prints when it thinks it writes to a terminal. */
export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "");
}

/** The command on one line, for the card header. The full command goes into the tooltip. */
export function shellCommand(tool: Pick<ToolInfo, "command" | "title">): { line: string; full: string } {
  const full = (tool.command ?? tool.title.replace(/^`([\s\S]*)`$/, "$1")).trim();
  return { line: full.replace(/\s+/g, " "), full };
}

export function fileCount(count: number): string {
  return count === 1 ? "1 file" : `${count} files`;
}

/** The directory and the name of a path, relative to the agent root when it is under it. */
export function splitPath(path: string, rootPath: string | undefined): { name: string; dir: string } {
  const relative = relativeTo(path, rootPath).replace(/[\\/]+$/, "");
  const cut = Math.max(relative.lastIndexOf("/"), relative.lastIndexOf("\\"));
  if (cut === -1) return { name: relative, dir: "" };
  return { name: relative.slice(cut + 1), dir: relative.slice(0, cut) };
}

export function kindIcon(kind: string): IconName {
  switch (kind) {
    case "read":
      return "files";
    case "search":
      return "search";
    case "fetch":
      return "at";
    case "think":
      return "bulb";
    case "execute":
      return "terminal";
    default:
      return "sparkle";
  }
}

function firstWord(title: string): string {
  return title.trim().split(/\s+/)[0] ?? "";
}

/** The part of a title after its first word, without the backticks around a path or a command. `Edit File` and `Delete File`, the titles before the path is known, have no target. */
function titleTarget(title: string): string {
  const rest = title.trim().replace(/^\S+\s*/, "");
  if (/^file$/i.test(rest)) return "";
  return rest.replace(/`/g, "");
}

/** The first backtick span of a title, or else the part after the first word. For a search, that is the pattern or the query. */
export function searchQuery(title: string): string {
  const quoted = /`([^`]+)`/.exec(title);
  return quoted ? quoted[1]! : titleTarget(title);
}

function searchVerb(title: string): string {
  return /^grep\b/i.test(title.trim()) ? "Grep" : "Search";
}

/** The line of an explored file or query: "Read src/a.ts", "Grep foo". */
export function exploreVerb(tool: Pick<ToolInfo, "kind" | "title">): string {
  if (tool.kind === "read") return "Read";
  if (tool.kind === "search") return searchVerb(tool.title);
  return firstWord(tool.title) || "Step";
}

/** `path` is set for a tool call that names a file, so the row can link it. */
export function exploreTarget(tool: Pick<ToolInfo, "kind" | "title" | "locations">, rootPath: string | undefined): { text: string; path?: string } {
  if (tool.kind === "search") return { text: relativeTo(searchQuery(tool.title), rootPath) };
  const path = tool.locations?.[0];
  if (path) return { text: relativeTo(path, rootPath), path };
  return { text: relativeTo(titleTarget(tool.title) || tool.title, rootPath) };
}

/** A file that two tool calls read counts once, and so does a query that two searches ran. */
export function exploreCount(tools: Array<Pick<ToolInfo, "kind" | "title" | "locations">>): number {
  const keys = new Set(tools.map((tool) => (tool.kind === "search" ? `search:${searchQuery(tool.title)}` : (tool.locations?.[0] ?? tool.title))));
  return keys.size;
}

/** The short verb of a step in a subagent's log. */
export function stepVerb(tool: Pick<ToolInfo, "kind" | "title">): string {
  switch (tool.kind) {
    case "read":
      return "Read";
    case "search":
      return searchVerb(tool.title);
    case "edit":
      return "Edit";
    case "delete":
      return "Delete";
    case "move":
      return "Move";
    case "execute":
      return "Shell";
    case "fetch":
      return "Fetch";
    case "think":
      return "Think";
    default:
      return firstWord(tool.title) || "Step";
  }
}

/** The path, the command or the query of a step in a subagent's log. */
export function stepTarget(tool: Pick<ToolInfo, "kind" | "title" | "locations" | "command">, rootPath: string | undefined): string {
  if (tool.kind === "execute") return tool.command ?? relativeTo(tool.title.replace(/`/g, ""), rootPath);
  if (tool.kind === "search") return relativeTo(searchQuery(tool.title), rootPath);
  const path = tool.locations?.[0];
  if (path) return relativeTo(path, rootPath);
  // The first title of an edit, "Edit File", names no file yet.
  if (["read", "edit", "delete", "move", "fetch"].includes(tool.kind)) return relativeTo(titleTarget(tool.title), rootPath);
  return relativeTo(tool.title.replace(/`/g, ""), rootPath);
}

/** What the subagent does now, from its newest step: "Reading src/a.ts". */
export function currentStep(tool: Pick<ToolInfo, "kind" | "title" | "locations" | "command"> | undefined, rootPath: string | undefined): string {
  if (!tool) return "Starting…";
  const target = stepTarget(tool, rootPath);
  switch (tool.kind) {
    case "read":
      return target ? `Reading ${target}` : "Reading…";
    case "search":
      return target ? `Searching ${target}` : "Searching…";
    case "edit":
      return target ? `Editing ${target}` : "Editing…";
    case "delete":
      return target ? `Deleting ${target}` : "Deleting…";
    case "execute":
      return `Running ${target}`;
    case "fetch":
      return target ? `Fetching ${target}` : "Fetching…";
    default:
      return relativeTo(tool.title.replace(/`/g, ""), rootPath);
  }
}

export const SHARED_WARNING = "Another chat also changed this file while this turn ran. Reverting it can undo that chat's work.";

/** The lines of the files that have a count. A file with no count (a binary file, or one without a copy) adds nothing. */
export function changeTotals(files: Array<Pick<FileChangeInfo, "added" | "removed">>): { added: number; removed: number } {
  return files.reduce<{ added: number; removed: number }>((total, file) => ({ added: total.added + (file.added ?? 0), removed: total.removed + (file.removed ?? 0) }), { added: 0, removed: 0 });
}

/** How many files another chat also changed. `sharedWith` can name a file that the list leaves out, so it counts when no listed file matches. */
export function sharedCount(files: Array<Pick<FileChangeInfo, "path">>, sharedWith: readonly string[]): number {
  const shared = new Set(sharedWith);
  return files.filter((file) => shared.has(file.path)).length || shared.size;
}

export function sharedNote(count: number): string {
  return `${count === 1 ? "1 file was" : `${count} files were`} also changed by another chat`;
}

/** The head of the changes list: the agent's files, and the other changes after a dot. `otherCount` includes the files that the list omits. */
export function changesHeadline(editedCount: number, otherCount: number): { main: string; extra: string } {
  if (editedCount === 0) return { main: `${fileCount(otherCount)} changed by commands or you`, extra: "" };
  return { main: `${fileCount(editedCount)} changed`, extra: otherCount > 0 ? `${otherCount} by commands or you` : "" };
}

export type SubagentPhase = "running" | "completed" | "cancelled" | "failed";

/** `completed` and `cancelled` are the states that the CLI sends and that have their own look. `failed`, `disconnected` and any state that the CLI adds later are ended states that did not work out. */
export function subagentPhase(state: string): SubagentPhase {
  if (state === "running") return "running";
  if (state === "completed") return "completed";
  return state === "cancelled" ? "cancelled" : "failed";
}

/** The muted label of an ended subagent that has no result text. */
export function stateLabel(state: string): string {
  switch (state) {
    case "running":
      return "Running";
    case "completed":
      return "Completed";
    case "cancelled":
      return "Cancelled";
    case "failed":
      return "Failed";
    case "disconnected":
      return "Disconnected";
    default:
      return state ? state[0]!.toUpperCase() + state.slice(1) : "Ended";
  }
}

export interface SubagentBadge {
  label: string;
  tone: "general" | "explore" | "other";
  title?: string;
}

export function subagentBadge(name: string, model?: string): SubagentBadge {
  const title = model ? `Model: ${model}` : undefined;
  if (name === "generalPurpose") return { label: "General", tone: "general", title };
  if (name === "explore") return { label: "Explore", tone: "explore", title };
  return { label: name || "Subagent", tone: "other", title };
}

/** The name of a subagent's model: the picker row whose legacy model ID (`executors`) is `slug`, else the ID itself. */
export function subagentModelLabel(slug: string, planModel?: Pick<PlanModel, "model" | "executors">): string {
  const value = planModel && Object.keys(planModel.executors).find((key) => planModel.executors[key] === slug);
  return planModel?.model.values.find((row) => row.value === value)?.name ?? slug;
}

export interface SubagentsSummary {
  label: string;
  tone: "run" | "pass" | "fail" | "neutral";
  running: number;
}

/** The pill in the head of the card. */
export function subagentsSummary(states: string[]): SubagentsSummary {
  const phases = states.map(subagentPhase);
  const count = (phase: SubagentPhase) => phases.filter((candidate) => candidate === phase).length;
  const running = count("running");
  if (running) return { label: `${running} running`, tone: "run", running };
  const completed = count("completed");
  if (completed === phases.length) return { label: "All done", tone: "pass", running };
  const cancelled = count("cancelled");
  const failed = count("failed");
  const parts = [completed && `${completed} done`, cancelled && `${cancelled} cancelled`, failed && `${failed} failed`].filter(Boolean);
  return { label: parts.join(" · "), tone: failed ? "fail" : "neutral", running };
}

export function subagentsTitle(count: number): string {
  return count === 1 ? "1 subagent" : `${count} subagents`;
}

interface Timed {
  state: string;
  startedAt?: number;
  endedAt?: number;
}

/** Milliseconds since the subagent started, or the time it ran. A replayed subagent has no start, so it has no time. */
export function elapsedMs(item: Timed, now: number): number | undefined {
  if (item.startedAt === undefined) return undefined;
  const end = item.endedAt ?? (subagentPhase(item.state) === "running" ? now : item.startedAt);
  return Math.max(0, end - item.startedAt);
}

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** At least two subagents of the group ran at the same time. A running subagent has not ended. A subagent without a start (a replayed one) tells nothing. */
export function ranInParallel(items: Timed[]): boolean {
  const spans = items.flatMap((item) => (item.startedAt === undefined ? [] : [{ start: item.startedAt, end: item.endedAt ?? (subagentPhase(item.state) === "running" ? Infinity : item.startedAt) }]));
  return spans.some((a, index) => spans.slice(index + 1).some((b) => a.start < b.end && b.start < a.end));
}

/** Why an edit card shows no diff of its own. */
export type EditNote = "again" | "pending" | "noop" | "unchanged" | "history";

export const editNoteText: Record<EditNote, { label: string; title: string }> = {
  again: { label: "edited again", title: "The agent edited this file again later in the turn. The last edit card of the file shows the file's net changes." },
  pending: { label: "diff soon", title: "beam is reading the file to show this edit's diff. If the diff does not appear, the file is too large or not text, and the Diff button shows the changes so far." },
  noop: { label: "no change", title: "This edit left the file as it was." },
  unchanged: { label: "no net change", title: "The file is the same as before the turn, or beam couldn't read it, so there is no diff." },
  history: { label: "no diff", title: "beam keeps no copies of files for a chat that it loaded from the history, so this edit has no diff." },
};

/**
 * The note of an edit, delete or move card. A completed edit of a live turn gets its own change (`own`) a moment after it completes, and the card shows its diff and counts.
 * Without `own` (the read is pending or failed, the call is a replay), the card falls back to the turn's changes, which arrive when the turn ends and hold one net change per file, shown by the file's last edit card (`diffOwners`).
 * `turn` is absent for a replayed tool call. `entry` is the turn's change of the card's file, if any. `turnRunning`: the card's turn has not ended.
 */
export function editNote({ kind, status, path, turn, own, entry, owner, turnRunning }: { kind: string; status: string; path: string | undefined; turn: string | undefined; own: EditChangeInfo | undefined; entry: FileChangeInfo | undefined; owner: boolean; turnRunning: boolean }): EditNote | undefined {
  if (!path) return undefined;
  if (own) return own.added === 0 && own.removed === 0 ? "noop" : undefined;
  // Also while the edit runs or after it failed, because the counts of the entry belong to the last card.
  if (turn && kind === "edit" && !owner) return "again";
  const phase = toolPhase(status);
  if (phase === "running" || phase === "failed" || entry) return undefined;
  if (!turn) return "history";
  return turnRunning ? "pending" : "unchanged";
}

/** The edit tool calls that show their file's diff. A file that a turn edits twice has one net diff, so only its last edit card shows it. */
export function diffOwners(items: readonly Item[]): Set<string> {
  const last = new Map<string, string>();
  for (const item of items) {
    const path = item.kind === "tool" && item.turn && item.tool.kind === "edit" ? item.tool.locations?.[0] : undefined;
    if (item.kind === "tool" && item.turn && path) last.set(`${item.turn}\0${path}`, item.id);
  }
  return new Set(last.values());
}

/** The chosen options of a question after a click: a single-choice question holds the clicked option, a multiple-choice question toggles it. */
export function toggleOption(selected: string[], optionId: string, allowMultiple: boolean): string[] {
  if (!allowMultiple) return [optionId];
  return selected.includes(optionId) ? selected.filter((id) => id !== optionId) : [...selected, optionId];
}

/** Whether Submit is enabled: every question has a choice or a typed answer. */
export function allAnswered(questions: QuestionInfo[], selections: Record<string, string[]>, texts: Record<string, string> = {}): boolean {
  return questions.every((question) => (selections[question.id]?.length ?? 0) > 0 || !!texts[question.id]?.trim());
}

/** The answers in the order of the questions, in the format that the extension sends. */
export function answersFrom(questions: QuestionInfo[], selections: Record<string, string[]>, texts: Record<string, string> = {}): QuestionAnswer[] {
  return questions.map((question) => {
    const text = texts[question.id]?.trim();
    return { questionId: question.id, selectedOptionIds: selections[question.id] ?? [], ...(text ? { text } : {}) };
  });
}

/** A click answers at once when there is one single-choice question, so the card needs no Submit button. */
export function answersOnClick(questions: QuestionInfo[]): boolean {
  return questions.length === 1 && !questions[0]!.allowMultiple;
}

/** The labels of the chosen options of one question, in the order of the options. */
export function chosenLabels(question: QuestionInfo, answers: QuestionAnswer[] | undefined): string[] {
  const answer = answers?.find((entry) => entry.questionId === question.id);
  const chosen = new Set(answer?.selectedOptionIds);
  return [...question.options.filter((option) => chosen.has(option.id)).map((option) => option.label), ...(answer?.text ? [answer.text] : [])];
}

export interface ActivitySummary {
  icon: IconName;
  label: string;
}

export function activityHasRunning(items: readonly ActivityItem[]): boolean {
  return items.some((item) => (item.kind === "tool" && toolPhase(item.tool.status) === "running") || (item.kind === "subagent" && subagentPhase(item.state) === "running"));
}

/** Extracts the leading **Heading** or first sentence from a thought's markdown as plain text for the live preview line. */
export function liveThoughtPreview(markdown: string): string {
  const heading = /^\s*\*\*([^*\r\n]+)\*\*[ \t]*\r?(?:\n|$)/.exec(markdown)?.[1];
  const text = (heading ?? markdown)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]*(?:#{1,6}|[-*+]|\d+\.)[ \t]+/gm, "")
    .replace(/`+|\*\*|~~/g, "")
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?![\w*])/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
  if (heading !== undefined) return text;
  const end = /[.?!]["'”’)]?(?=\s)/.exec(text);
  return end ? text.slice(0, end.index + end[0].length) : text;
}

/** Preview line of the newest non-empty thought in an active activity group, if any. */
export function activityLiveThought(items: readonly ActivityItem[]): string | undefined {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (item.kind !== "thought") continue;
    const line = liveThoughtPreview(item.text);
    if (line) return line;
  }
  return undefined;
}

/** Live status line for an active collapsed activity group: the newest running tool or subagent step, else thinking/working. */
export function activityLiveLabel(items: readonly ActivityItem[], rootPath: string | undefined): string {
  const runningSubagents = items.filter((item): item is SubagentItem => item.kind === "subagent" && subagentPhase(item.state) === "running");
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (item.kind === "tool" && toolPhase(item.tool.status) === "running") {
      return currentStep(item.tool, rootPath);
    }
    if (item.kind === "subagent" && subagentPhase(item.state) === "running") {
      if (runningSubagents.length > 1) return `Running ${runningSubagents.length} subagents…`;
      const step = item.steps.at(-1)?.tool;
      return step ? currentStep(step, rootPath) : item.task ? `Running ${item.task}` : "Running subagent…";
    }
  }
  return items.at(-1)?.kind === "thought" ? "Thinking…" : "Working…";
}

const plural = (count: number, singular: string, pluralForm = `${singular}s`): string => `${count} ${count === 1 ? singular : pluralForm}`;

/** Summary icon and phrase for a finished activity group, e.g. "Ran 12 commands and changed 1 file". */
export function activitySummary(items: readonly ActivityItem[]): ActivitySummary {
  const explore: ToolInfo[] = [];
  const changed = new Set<string>();
  let commands = 0;
  let fetches = 0;
  let subagents = 0;
  let others = 0;
  for (const item of items) {
    if (item.kind === "thought") continue;
    if (item.kind === "subagent") {
      subagents++;
      continue;
    }
    switch (item.tool.kind) {
      case "read":
      case "search":
        explore.push(item.tool);
        break;
      case "execute":
        commands++;
        break;
      case "edit":
      case "delete":
      case "move":
        changed.add(item.tool.locations?.[0] ?? item.tool.title);
        break;
      case "fetch":
        fetches++;
        break;
      case "think":
        break;
      default:
        others++;
        break;
    }
  }
  const explored = exploreCount(explore);
  const parts: Array<{ phrase: string; icon: IconName }> = [];
  if (commands > 0) parts.push({ phrase: `ran ${plural(commands, "command")}`, icon: "terminal" });
  if (explored > 0) parts.push({ phrase: `explored ${fileCount(explored)}`, icon: explore.every((tool) => tool.kind === "search") ? "search" : "files" });
  if (changed.size > 0) parts.push({ phrase: `changed ${fileCount(changed.size)}`, icon: "files" });
  if (fetches > 0) parts.push({ phrase: `fetched ${plural(fetches, "page")}`, icon: "at" });
  if (subagents > 0) parts.push({ phrase: `used ${plural(subagents, "subagent")}`, icon: "fork" });
  if (others > 0) parts.push({ phrase: `called ${plural(others, "tool")}`, icon: "hammer" });
  if (parts.length === 0) return { icon: "bulb", label: "Thought" };
  const phrases = parts.map((part) => part.phrase);
  const joined = phrases.length === 1 ? phrases[0]! : `${phrases.slice(0, -1).join(", ")} and ${phrases.at(-1)}`;
  return { icon: parts.length === 1 ? parts[0]!.icon : "hammer", label: joined[0]!.toUpperCase() + joined.slice(1) };
}
