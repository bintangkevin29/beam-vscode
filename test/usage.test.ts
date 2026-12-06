import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import initSqlJs from "sql.js";
import { configDir, decodeUsage, mergeWal, readUsage, storePath } from "../src/usage";

const require = createRequire(import.meta.url);
const wasmPath = require.resolve("sql.js/dist/sql-wasm.wasm");

// A minimal protobuf writer, enough to build the CLI's `ConversationStateStructure` for the decoder.
const varint = (value: number): number[] => {
  const out: number[] = [];
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest % 0x80) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  out.push(rest);
  return out;
};
const number = (field: number, value: number): number[] => [...varint(field * 8), ...varint(value)];
const bytes = (field: number, value: number[] | Uint8Array | string): number[] => {
  const body = typeof value === "string" ? [...new TextEncoder().encode(value)] : [...value];
  return [...varint(field * 8 + 2), ...varint(body.length), ...body];
};
const category = (id: string, label: string, tokens?: number, chars = 0) => bytes(3, [...bytes(1, id), ...bytes(2, label), ...(tokens === undefined ? [] : number(3, tokens)), ...number(4, chars)]);

function rootBlob(used: number, max: number, categories: number[][]): Uint8Array {
  const snapshot = [...number(1, used), ...number(2, max), ...categories.flat()];
  const details = [...number(1, used), ...number(2, max), ...bytes(3, snapshot)];
  // Other fields of the state, before and after the token details, must not matter.
  return Uint8Array.from([...bytes(1, "[]"), ...bytes(5, details), ...number(10, 1), ...bytes(22, "agent")]);
}

test("decodeUsage reads the totals and the categories in order", () => {
  const usage = decodeUsage(rootBlob(90188, 1_000_000, [category("system_prompt", "System prompt", 2057, 5342), category("skills", "Skills", 22555), category("conversation", "Conversation", 37586)]));
  assert.deepEqual(usage, {
    used: 90188,
    max: 1_000_000,
    categories: [
      { id: "system_prompt", label: "System prompt", tokens: 2057 },
      { id: "skills", label: "Skills", tokens: 22555 },
      { id: "conversation", label: "Conversation", tokens: 37586 },
    ],
  });
});

test("decodeUsage drops categories without tokens and falls back to the label's ID", () => {
  const usage = decodeUsage(rootBlob(5, 100, [category("summarized_conversation", "Summarized conversation"), category("new_thing", "", 5)]));
  assert.deepEqual(usage?.categories, [{ id: "new_thing", label: "new_thing", tokens: 5 }]);
});

test("decodeUsage takes the totals from the breakdown when the details lack them", () => {
  const snapshot = [...number(1, 7), ...number(2, 50), ...category("rules", "Rules", 7)];
  const root = Uint8Array.from(bytes(5, bytes(3, snapshot)));
  assert.deepEqual(decodeUsage(root), { used: 7, max: 50, categories: [{ id: "rules", label: "Rules", tokens: 7 }] });
});

test("decodeUsage handles token counts above 32 bits", () => {
  assert.equal(decodeUsage(rootBlob(5_000_000_000, 6_000_000_000, []))?.used, 5_000_000_000);
});

test("decodeUsage returns null without token details, without a window size, or for bytes that do not parse", () => {
  assert.equal(decodeUsage(Uint8Array.from(bytes(1, "x"))), null);
  assert.equal(decodeUsage(rootBlob(10, 0, [])), null);
  assert.equal(decodeUsage(Uint8Array.from(bytes(5, number(1, 10)))), null);
  const good = rootBlob(10, 100, [category("rules", "Rules", 10)]);
  assert.equal(decodeUsage(good.subarray(0, good.length - 3)), null);
  assert.equal(decodeUsage(Uint8Array.from([0x0b])), null);
  assert.equal(decodeUsage(new Uint8Array()), null);
});

test("storePath is the ACP session's folder in the CLI's config folder", () => {
  assert.equal(storePath("/c", "abc"), path.join("/c", "acp-sessions", "abc", "store.db"));
});

test("configDir follows the CLI's variables", () => {
  assert.equal(configDir({ CURSOR_CONFIG_DIR: "/x", XDG_CONFIG_HOME: "/y" }), "/x");
  assert.equal(configDir({ CURSOR_CONFIG_DIR: "  ", XDG_CONFIG_HOME: "/y" }), path.join("/y", "cursor"));
  assert.match(configDir({}), /\.cursor$/);
});

const PAGE = 512;

function page(fill: number): Uint8Array {
  return new Uint8Array(PAGE).fill(fill);
}

function checksum(parts: Uint8Array[], seed: [number, number]): [number, number] {
  let [s0, s1] = seed;
  for (const part of parts) {
    const view = new DataView(part.buffer, part.byteOffset, part.byteLength);
    for (let i = 0; i + 8 <= part.length; i += 8) {
      s0 = (s0 + view.getUint32(i, true) + s1) >>> 0;
      s1 = (s1 + view.getUint32(i + 4, true) + s0) >>> 0;
    }
  }
  return [s0, s1];
}

interface Frame {
  page: number;
  data: Uint8Array;
  /** Database size in pages for a commit frame, else 0. */
  commit?: number;
  salt?: [number, number];
}

/** A WAL in the little-endian format (magic `0x377f0682`), with valid checksums unless `corrupt` names a frame. */
function wal(frames: Frame[], corrupt = -1): Uint8Array {
  const salt: [number, number] = [11, 22];
  const header = new Uint8Array(32);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, 0x377f0682);
  headerView.setUint32(4, 3007000);
  headerView.setUint32(8, PAGE);
  headerView.setUint32(16, salt[0]);
  headerView.setUint32(20, salt[1]);
  let sum = checksum([header.subarray(0, 24)], [0, 0]);
  headerView.setUint32(24, sum[0]);
  headerView.setUint32(28, sum[1]);
  const out: Uint8Array[] = [header];
  frames.forEach((frame, index) => {
    const head = new Uint8Array(24);
    const view = new DataView(head.buffer);
    const used = frame.salt ?? salt;
    view.setUint32(0, frame.page);
    view.setUint32(4, frame.commit ?? 0);
    view.setUint32(8, used[0]);
    view.setUint32(12, used[1]);
    sum = checksum([head.subarray(0, 8), frame.data], sum);
    view.setUint32(16, index === corrupt ? sum[0] ^ 1 : sum[0]);
    view.setUint32(20, sum[1]);
    out.push(head, frame.data);
  });
  return Uint8Array.from(out.flatMap((part) => [...part]));
}

function main(...fills: number[]): Uint8Array {
  return Uint8Array.from(fills.flatMap((fill) => [...page(fill)]));
}

const at = (image: Uint8Array, number: number) => image.subarray((number - 1) * PAGE, number * PAGE);
/** Page 1 with bytes 18 and 19 (the journal mode) ignored. */
const body = (image: Uint8Array) => [...at(image, 1)].filter((_, index) => index !== 18 && index !== 19);

test("mergeWal applies committed frames and leaves the rest", () => {
  const image = mergeWal(main(0x11, 0x22), wal([{ page: 2, data: page(0x33), commit: 2 }, { page: 1, data: page(0x44) }]));
  assert.equal(image.length, 2 * PAGE);
  assert.deepEqual(body(image), body(main(0x11)));
  assert.deepEqual([...at(image, 2)], [...page(0x33)]);
});

test("mergeWal uses the newest committed version of a page and grows the database", () => {
  const image = mergeWal(
    main(0x11, 0x22),
    wal([
      { page: 2, data: page(0x33), commit: 2 },
      { page: 2, data: page(0x55) },
      { page: 3, data: page(0x66), commit: 3 },
    ]),
  );
  assert.equal(image.length, 3 * PAGE);
  assert.deepEqual([...at(image, 2)], [...page(0x55)]);
  assert.deepEqual([...at(image, 3)], [...page(0x66)]);
});

test("mergeWal stops at a frame with a wrong checksum or other salts", () => {
  const frames: Frame[] = [
    { page: 2, data: page(0x33), commit: 2 },
    { page: 2, data: page(0x55), commit: 2 },
  ];
  assert.deepEqual([...at(mergeWal(main(0x11, 0x22), wal(frames, 1)), 2)], [...page(0x33)]);
  assert.deepEqual([...at(mergeWal(main(0x11, 0x22), wal([frames[0]!, { ...frames[1]!, salt: [1, 2] }])), 2)], [...page(0x33)]);
  assert.deepEqual([...at(mergeWal(main(0x11, 0x22), wal(frames, 0)), 2)], [...page(0x22)]);
});

test("mergeWal ignores a missing, short or unknown WAL, and marks the image as a rollback-journal database", () => {
  const original = main(0x11, 0x22);
  original[18] = 2;
  original[19] = 2;
  for (const log of [undefined, new Uint8Array(10), new Uint8Array(200)]) {
    const image = mergeWal(original, log);
    assert.equal(image.length, original.length);
    assert.equal(image[18], 1);
    assert.equal(image[19], 1);
  }
  assert.equal(original[18], 2, "the input is not changed");
});

async function makeStore(config: string, sessionId: string, blob: Uint8Array, rootId = "abc123"): Promise<string> {
  const SQL = await initSqlJs({ locateFile: () => wasmPath });
  const db = new SQL.Database();
  db.run("create table blobs (id text primary key, data blob)");
  db.run("create table meta (key integer primary key, value text)");
  db.run("insert into blobs values (?, ?)", ["other", Uint8Array.from([1, 2, 3])]);
  db.run("insert into blobs values (?, ?)", [rootId, blob]);
  const json = JSON.stringify({ agentId: sessionId, latestRootBlobId: rootId, name: "x" });
  db.run("insert into meta values (0, ?)", [Buffer.from(json).toString("hex")]);
  const file = storePath(config, sessionId);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, db.export());
  db.close();
  return file;
}

test("readUsage reads the latest root blob from a store", async () => {
  const config = mkdtempSync(path.join(tmpdir(), "beam-usage-"));
  try {
    await makeStore(config, "s1", rootBlob(1234, 200_000, [category("rules", "Rules", 1000), category("conversation", "Conversation", 234)]));
    const usage = await readUsage({ configDir: config, sessionId: "s1", wasmPath });
    assert.deepEqual(usage, { used: 1234, max: 200_000, categories: [{ id: "rules", label: "Rules", tokens: 1000 }, { id: "conversation", label: "Conversation", tokens: 234 }] });
  } finally {
    rmSync(config, { recursive: true, force: true });
  }
});

test("readUsage applies the WAL next to the store", async () => {
  const config = mkdtempSync(path.join(tmpdir(), "beam-usage-"));
  try {
    const file = await makeStore(config, "s1", rootBlob(1, 100, []));
    // A WAL that holds a changed page 1 is merged. A page that SQLite cannot read as a database makes the read fail, which gives null.
    const broken = Uint8Array.from(page(0x7f));
    writeFileSync(`${file}-wal`, wal([{ page: 1, data: broken, commit: 1 }]));
    assert.equal(await readUsage({ configDir: config, sessionId: "s1", wasmPath }), null);
  } finally {
    rmSync(config, { recursive: true, force: true });
  }
});

test("readUsage returns null for a session without a store, a store without a root blob and garbage", async () => {
  const config = mkdtempSync(path.join(tmpdir(), "beam-usage-"));
  try {
    assert.equal(await readUsage({ configDir: config, sessionId: "none", wasmPath }), null);
    await makeStore(config, "s2", rootBlob(1, 100, []), "abc123");
    // The meta row names a blob that does not exist when the store is read with another root ID.
    const SQL = await initSqlJs({ locateFile: () => wasmPath });
    const db = new SQL.Database();
    db.run("create table blobs (id text primary key, data blob)");
    db.run("create table meta (key integer primary key, value text)");
    db.run("insert into meta values (0, ?)", [Buffer.from(JSON.stringify({ latestRootBlobId: "missing" })).toString("hex")]);
    const file = storePath(config, "s3");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, db.export());
    assert.equal(await readUsage({ configDir: config, sessionId: "s3", wasmPath }), null);
    const garbage = storePath(config, "s4");
    mkdirSync(path.dirname(garbage), { recursive: true });
    writeFileSync(garbage, "not a database");
    assert.equal(await readUsage({ configDir: config, sessionId: "s4", wasmPath }), null);
  } finally {
    rmSync(config, { recursive: true, force: true });
  }
});
