import { createContext, useContext } from "react";
import { IMAGE_MIME_TYPES, MAX_DROP_BYTES, MAX_IMAGE_BYTES, type Attachment, type ConfigSelect, type ExecutorCatalog, type FileChangeInfo, type ImageAttachment, type ModelCatalog } from "../protocol";
import type { Item } from "./state";

/** The chat (tab) that the components below it act on. `App` provides it, and every `post` of a chat-scoped message reads it. */
export const ChatIdContext = createContext("");

export function useChatId(): string {
  return useContext(ChatIdContext);
}

/** The files of each turn's changes card, by turn ID. `Thread` provides it, so an edit card can tell whether its file can be reverted. */
export const ChangesContext = createContext<ReadonlyMap<string, FileChangeInfo[]>>(new Map());

/** The chat's `model` option, the catalog and the executor levels. `Thread` provides it, so a plan card can offer a model and an effort for the Task subagent of a subagent build. */
export const PlanModelContext = createContext<PlanModel | undefined>(undefined);

export interface PlanModel {
  model: ConfigSelect;
  catalog: ModelCatalog;
  executors: ExecutorCatalog;
}

/** The IDs of the edit tool calls that show their file's diff (`diffOwners`). `Thread` provides it. */
export const DiffOwnersContext = createContext<ReadonlySet<string>>(new Set());

export function changesByTurn(items: Item[]): Map<string, FileChangeInfo[]> {
  return new Map(items.flatMap((item) => (item.kind === "changes" ? [[item.id, item.files] as const] : [])));
}

/** Shortens absolute paths under the agent root, in a path or in a tool call title. */
export function relativeTo(text: string, rootPath: string | undefined): string {
  if (!rootPath) return text;
  return text.split(`${rootPath}/`).join("").split(`${rootPath}\\`).join("");
}

export function baseName(file: string): string {
  return file.split(/[\\/]/).pop() || file;
}

export function dataUrl(image: ImageAttachment): string {
  return `data:${image.mimeType};base64,${image.data}`;
}

/** A file or folder is added once. A text attachment replaces an older one with the same URI, so that adding the problems again sends the new list. Images can repeat. */
export function withAttachments(current: Attachment[], added: Attachment[]): Attachment[] {
  const result = [...current];
  for (const attachment of added) {
    if (attachment.kind === "file" && result.some((existing) => existing.kind === "file" && existing.path === attachment.path)) continue;
    const older = attachment.kind === "text" ? result.findIndex((existing) => existing.kind === "text" && existing.uri === attachment.uri) : -1;
    if (older === -1) result.push(attachment);
    else result[older] = attachment;
  }
  return result;
}

export function attachmentKey(attachment: Attachment, index: number): string {
  if (attachment.kind === "file") return attachment.path;
  return attachment.kind === "text" ? attachment.uri : `image-${index}`;
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export async function readImages(files: File[], onError: (message: string) => void): Promise<ImageAttachment[]> {
  const images: ImageAttachment[] = [];
  for (const file of files) {
    const name = file.name || "image";
    if (!IMAGE_MIME_TYPES.includes(file.type)) {
      onError(`beam can't attach ${name}. From outside VS Code, it can attach only PNG, JPEG, GIF and WebP images.`);
      continue;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      onError(`${name} is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB, so beam didn't attach it.`);
      continue;
    }
    try {
      images.push({ kind: "image", name, mimeType: file.type, data: await readBase64(file) });
    } catch (error) {
      onError(`beam couldn't read ${name}: ${String(error)}`);
    }
  }
  return images;
}

/** A dropped folder has no bytes, so `FileReader` fails and `onError` reports it. */
export async function readDropped(files: File[], onError: (message: string) => void): Promise<Array<{ name: string; data: string }>> {
  const dropped: Array<{ name: string; data: string }> = [];
  for (const file of files) {
    const name = file.name || "file";
    if (file.size > MAX_DROP_BYTES) {
      onError(`${name} is larger than ${MAX_DROP_BYTES / 1024 / 1024} MB, so beam didn't attach it.`);
      continue;
    }
    try {
      dropped.push({ name, data: await readBase64(file) });
    } catch (error) {
      onError(`beam couldn't read ${name}: ${String(error)}`);
    }
  }
  return dropped;
}
