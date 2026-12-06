import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import initSqlJs, { type SqlJsStatic } from "sql.js";
import type { ContextCategory, ContextUsage } from "./protocol";

// The CLI sends no usage over ACP. It keeps `token_details` in the conversation state of each session, in
// `<config dir>/acp-sessions/<session ID>/store.db` (SQLite, WAL mode: the main file is nearly empty until a checkpoint).
// `meta` names the latest root blob, and the root blob is a protobuf message `ConversationStateStructure` whose field 5
// is the token details. Everything here is read from the CLI's internal format (docs/cursor-acp.md, "Context usage"),
// so any failure gives `null`.

/** The CLI's own rule: `CURSOR_CONFIG_DIR`, else `$XDG_CONFIG_HOME/cursor`, else `~/.cursor`. */
export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.CURSOR_CONFIG_DIR?.trim()) return env.CURSOR_CONFIG_DIR;
  if (env.XDG_CONFIG_HOME?.trim()) return path.join(env.XDG_CONFIG_HOME, "cursor");
  return path.join(homedir(), ".cursor");
}

export function storePath(config: string, sessionId: string): string {
  return path.join(config, "acp-sessions", sessionId, "store.db");
}

const WAL_HEADER = 32;
const FRAME_HEADER = 24;

function checksum(view: DataView, start: number, end: number, bigEndian: boolean, seed: [number, number]): [number, number] {
  let [s0, s1] = seed;
  for (let i = start; i + 8 <= end; i += 8) {
    s0 = (s0 + view.getUint32(i, !bigEndian) + s1) >>> 0;
    s1 = (s1 + view.getUint32(i + 4, !bigEndian) + s0) >>> 0;
  }
  return [s0, s1];
}

/**
 * The database image with the committed frames of the WAL applied. sql.js sees only a byte buffer, and the CLI's newest
 * writes are in the WAL until a checkpoint. Frames with other salts, a wrong checksum or no commit after them are ignored.
 * The result is marked as a rollback-journal database, so SQLite does not look for a WAL that does not exist in memory.
 */
export function mergeWal(main: Uint8Array, wal: Uint8Array | undefined): Uint8Array {
  let image = main;
  if (wal && wal.length >= WAL_HEADER) {
    const view = new DataView(wal.buffer, wal.byteOffset, wal.byteLength);
    const magic = view.getUint32(0);
    const pageSize = view.getUint32(8);
    if ((magic === 0x377f0682 || magic === 0x377f0683) && pageSize >= 512 && (pageSize & (pageSize - 1)) === 0) {
      const bigEndian = magic === 0x377f0683;
      const salt1 = view.getUint32(16);
      const salt2 = view.getUint32(20);
      let sum = checksum(view, 0, 24, bigEndian, [0, 0]);
      if (sum[0] === view.getUint32(24) && sum[1] === view.getUint32(28)) {
        const committed = new Map<number, number>();
        let pending = new Map<number, number>();
        let pages = 0;
        for (let at = WAL_HEADER; at + FRAME_HEADER + pageSize <= wal.length; at += FRAME_HEADER + pageSize) {
          if (view.getUint32(at + 8) !== salt1 || view.getUint32(at + 12) !== salt2) break;
          sum = checksum(view, at, at + 8, bigEndian, sum);
          sum = checksum(view, at + FRAME_HEADER, at + FRAME_HEADER + pageSize, bigEndian, sum);
          if (sum[0] !== view.getUint32(at + 16) || sum[1] !== view.getUint32(at + 20)) break;
          const page = view.getUint32(at);
          if (page === 0) break;
          pending.set(page, at + FRAME_HEADER);
          const commit = view.getUint32(at + 4);
          if (commit !== 0) {
            for (const [number, offset] of pending) committed.set(number, offset);
            pending = new Map();
            pages = commit;
          }
        }
        if (pages > 0) {
          image = new Uint8Array(pages * pageSize);
          image.set(main.subarray(0, Math.min(main.length, image.length)));
          for (const [number, offset] of committed) if (number <= pages) image.set(wal.subarray(offset, offset + pageSize), (number - 1) * pageSize);
        }
      }
    }
  }
  if (image === main) image = main.slice();
  if (image.length >= 20) {
    image[18] = 1;
    image[19] = 1;
  }
  return image;
}

class Reader {
  private at = 0;
  constructor(private readonly bytes: Uint8Array) {}

  get done(): boolean {
    return this.at >= this.bytes.length;
  }

  varint(): number {
    let value = 0;
    for (let i = 0; i < 10; i += 1) {
      if (this.at >= this.bytes.length) throw new Error("truncated varint");
      const byte = this.bytes[this.at++] ?? 0;
      value += (byte & 0x7f) * 2 ** (7 * i);
      if (byte < 0x80) return value;
    }
    throw new Error("long varint");
  }

  skip(count: number): Uint8Array {
    if (this.at + count > this.bytes.length) throw new Error("truncated field");
    const slice = this.bytes.subarray(this.at, this.at + count);
    this.at += count;
    return slice;
  }

  /** The next field: a number for a varint, bytes for the rest. Other wire types are an error. */
  next(): { field: number; value: number | Uint8Array } {
    const tag = this.varint();
    const field = Math.floor(tag / 8);
    const wire = tag % 8;
    if (wire === 0) return { field, value: this.varint() };
    if (wire === 2) return { field, value: this.skip(this.varint()) };
    if (wire === 1) return { field, value: this.skip(8) };
    if (wire === 5) return { field, value: this.skip(4) };
    throw new Error(`wire type ${wire}`);
  }
}

function* fieldsOf(bytes: Uint8Array): Generator<{ field: number; value: number | Uint8Array }> {
  const reader = new Reader(bytes);
  while (!reader.done) yield reader.next();
}

const text = new TextDecoder("utf-8", { fatal: true });

function decodeCategory(bytes: Uint8Array): ContextCategory | undefined {
  let id: string | undefined;
  let label: string | undefined;
  let tokens = 0;
  for (const { field, value } of fieldsOf(bytes)) {
    if (field === 1 && value instanceof Uint8Array) id = text.decode(value);
    else if (field === 2 && value instanceof Uint8Array) label = text.decode(value);
    else if (field === 3 && typeof value === "number") tokens = value;
  }
  return id && tokens > 0 ? { id, label: label || id, tokens } : undefined;
}

/**
 * `ConversationStateStructure.token_details` (field 5): `used_tokens` 1, `max_tokens` 2 and `breakdown` 3, a
 * `PromptTokenBreakdownSnapshot` (`total_used_tokens` 1, `max_tokens` 2, `categories` 3 with `id` 1, `label` 2,
 * `estimated_tokens` 3). Returns `null` for a message without a usable window size or one that does not parse.
 */
export function decodeUsage(root: Uint8Array): ContextUsage | null {
  try {
    let details: Uint8Array | undefined;
    for (const { field, value } of fieldsOf(root)) if (field === 5 && value instanceof Uint8Array) details = value;
    if (!details) return null;
    let used: number | undefined;
    let max: number | undefined;
    let snapshotUsed: number | undefined;
    let snapshotMax: number | undefined;
    const categories: ContextCategory[] = [];
    for (const { field, value } of fieldsOf(details)) {
      if (field === 1 && typeof value === "number") used = value;
      else if (field === 2 && typeof value === "number") max = value;
      else if (field === 3 && value instanceof Uint8Array) {
        for (const inner of fieldsOf(value)) {
          if (inner.field === 1 && typeof inner.value === "number") snapshotUsed = inner.value;
          else if (inner.field === 2 && typeof inner.value === "number") snapshotMax = inner.value;
          else if (inner.field === 3 && inner.value instanceof Uint8Array) {
            const category = decodeCategory(inner.value);
            if (category) categories.push(category);
          }
        }
      }
    }
    used ??= snapshotUsed;
    max ??= snapshotMax;
    if (used === undefined || max === undefined || max <= 0) return null;
    return { used, max, categories };
  } catch {
    return null;
  }
}

let sqlite: Promise<SqlJsStatic> | undefined;

function loadSqlite(wasmPath: string): Promise<SqlJsStatic> {
  sqlite ??= initSqlJs({ locateFile: () => wasmPath });
  sqlite.catch(() => (sqlite = undefined));
  return sqlite;
}

function metaRootId(value: unknown): string | undefined {
  try {
    const raw = typeof value === "string" ? Buffer.from(value, "hex").toString("utf8") : value instanceof Uint8Array ? Buffer.from(value).toString("utf8") : "";
    const id = (JSON.parse(raw) as { latestRootBlobId?: unknown }).latestRootBlobId;
    return typeof id === "string" ? id : undefined;
  } catch {
    return undefined;
  }
}

export interface UsageSource {
  configDir: string;
  sessionId: string;
  /** `sql-wasm.wasm` of sql.js. */
  wasmPath: string;
}

/** Reads the usage of a session from the CLI's store: `null` when the session has no store yet or the data cannot be read. */
export async function readUsage(source: UsageSource): Promise<ContextUsage | null> {
  const file = storePath(source.configDir, source.sessionId);
  try {
    const wal = await readFile(`${file}-wal`).catch(() => undefined);
    const main = await readFile(file);
    const SQL = await loadSqlite(source.wasmPath);
    const db = new SQL.Database(mergeWal(main, wal));
    try {
      let id: string | undefined;
      for (const value of db.exec("select value from meta")[0]?.values.flat() ?? []) id ??= metaRootId(value);
      if (!id) return null;
      const blob = db.exec("select data from blobs where id = ?", [id])[0]?.values[0]?.[0];
      return blob instanceof Uint8Array ? decodeUsage(blob) : null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}
