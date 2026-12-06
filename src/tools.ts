import path from "node:path";
import type * as acp from "@agentclientprotocol/sdk";
import type { ToolInfo } from "./protocol";

const MAX_OUTPUT = 20_000;

/**
 * `tool_call_update` sends only the fields that changed, so each update is merged into the previous state.
 * The CLI passes the model's path as it is, so a relative path is resolved against `root`, the session folder.
 */
export function mergeToolCall(previous: ToolInfo | undefined, update: acp.ToolCall | acp.ToolCallUpdate, root = ""): ToolInfo {
  return {
    title: update.title ?? previous?.title ?? "Tool call",
    kind: update.kind ?? previous?.kind ?? "other",
    status: update.status ?? previous?.status ?? "pending",
    detail: toolDetail(update) ?? previous?.detail,
    command: toolCommand(update.rawInput) ?? previous?.command,
    output: toolOutput(update.rawOutput) ?? previous?.output,
    locations: update.locations?.map((location) => absolute(root, location.path)) ?? previous?.locations,
    ...(previous?.background ? { background: previous.background } : {}),
  };
}

/** The paths of the `diff` entries that create a file. */
export function createdFiles(update: acp.ToolCall | acp.ToolCallUpdate, root = ""): string[] {
  // When the CLI builds the diff from a unified diff string, `oldText` keeps the `--- /dev/null` header line without its first character.
  return (update.content ?? []).flatMap((block) => (block.type === "diff" && (block.oldText == null || /^-+ \/dev\/null/.test(block.oldText)) ? [absolute(root, block.path)] : []));
}

const absolute = (root: string, file: string) => (root ? path.resolve(root, file) : file);

function toolDetail(update: acp.ToolCall | acp.ToolCallUpdate): string | undefined {
  const raw = update.rawOutput as { exitCode?: number } | undefined;
  if (typeof raw?.exitCode === "number" && raw.exitCode !== 0) return `exit code ${raw.exitCode}`;
  if (createdFiles(update).length) return "new file";
  return undefined;
}

function toolCommand(rawInput: unknown): string | undefined {
  const command = (rawInput as { command?: unknown } | undefined)?.command;
  return typeof command === "string" ? command : undefined;
}

function toolOutput(rawOutput: unknown): string | undefined {
  const raw = rawOutput as { stdout?: unknown; stderr?: unknown } | undefined;
  const text = [raw?.stdout, raw?.stderr]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .map((part) => part.replace(/\n$/, ""))
    .join("\n");
  if (!text) return undefined;
  return text.length > MAX_OUTPUT ? `…\n${text.slice(-MAX_OUTPUT)}` : text;
}
