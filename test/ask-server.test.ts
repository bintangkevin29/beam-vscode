import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { startAskServer } from "../src/ask-server";

type Http = { url: string; headers: Array<{ name: string; value: string }> };

/** Starts the server, closes it after the test, and records what `onAsk` and `onPrism` got. */
async function start(t: TestContext) {
  const asked: Array<{ chatId: string; args: unknown }> = [];
  const prism: Array<{ chatId: string; args: unknown }> = [];
  const server = await startAskServer(
    (chatId, args) => {
      asked.push({ chatId, args });
      return chatId === "gone" ? { text: "closed", isError: true } : { text: "shown" };
    },
    (chatId, args) => {
      prism.push({ chatId, args });
      return { text: "prism shown" };
    },
  );
  t.after(() => server.close());
  const entry = (chatId: string) => server.entry(chatId) as unknown as Http;
  const token = entry("chat-1").headers[0]!.value;
  const post = (url: string, body: unknown, authorization: string | undefined = token) =>
    fetch(url, { method: "POST", headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const rpc = async (chatId: string, method: string, params?: unknown) => {
    const response = await post(entry(chatId).url, { jsonrpc: "2.0", id: 1, method, params });
    assert.equal(response.status, 200);
    return (await response.json()) as { id: number; result?: any; error?: { code: number; message: string } };
  };
  return { asked, prism, entry, post, rpc };
}

test("the server needs the bearer token, a chat path and POST", async (t) => {
  const h = await start(t);
  const { url } = h.entry("chat-1");
  const body = { jsonrpc: "2.0", id: 1, method: "ping" };
  assert.equal((await h.post(url, body, "Bearer wrong")).status, 401);
  assert.equal((await h.post(url, body, "")).status, 401);
  assert.equal((await h.post(url.replace("/chat/chat-1", "/other"), body)).status, 404);
  const get = await fetch(url, { headers: { authorization: h.entry("chat-1").headers[0]!.value } });
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("allow"), "POST");
  assert.equal(h.asked.length, 0);
});

test("initialize, ping and tools/list answer like an MCP server", async (t) => {
  const h = await start(t);
  const init = await h.rpc("chat-1", "initialize", { protocolVersion: "2025-06-18" });
  assert.equal(init.result.serverInfo.name, "beam");
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.match(init.result.instructions, /ask_user/);
  assert.deepEqual((await h.rpc("chat-1", "ping")).result, {});
  const list = await h.rpc("chat-1", "tools/list");
  assert.deepEqual(list.result.tools.map((tool: { name: string }) => tool.name), ["ask_user", "prism_review"]);
});

test("tools/call hands the arguments and the chat to onAsk and returns its text", async (t) => {
  const h = await start(t);
  const args = { questions: [{ id: "q1", prompt: "Which?", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] }] };
  const shown = await h.rpc("chat-1", "tools/call", { name: "ask_user", arguments: args });
  assert.deepEqual(shown.result, { content: [{ type: "text", text: "shown" }] });
  assert.deepEqual(h.asked, [{ chatId: "chat-1", args }]);

  const gone = await h.rpc("gone", "tools/call", { name: "ask_user", arguments: args });
  assert.equal(gone.result.isError, true);
  assert.equal(gone.result.content[0].text, "closed");

  assert.equal((await h.rpc("chat-1", "tools/call", { name: "other" })).error?.code, -32602);
  assert.equal((await h.rpc("chat-1", "nope")).error?.code, -32601);
  assert.equal(h.asked.length, 2);
});

test("tools/call prism_review calls onPrism with the chat and the arguments, and nothing else", async (t) => {
  const h = await start(t);
  const shown = await h.rpc("chat-2", "tools/call", { name: "prism_review" });
  assert.deepEqual(shown.result, { content: [{ type: "text", text: "prism shown" }] });
  await h.rpc("chat-2", "tools/call", { name: "prism_review", arguments: { target: "231", pickModel: true } });
  assert.deepEqual(h.prism, [
    { chatId: "chat-2", args: undefined },
    { chatId: "chat-2", args: { target: "231", pickModel: true } },
  ]);
  assert.equal(h.asked.length, 0);
});

test("a notification gets 202 and a body that is not JSON gets a parse error", async (t) => {
  const h = await start(t);
  const { url } = h.entry("chat-1");
  assert.equal((await h.post(url, { jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  const bad = await h.post(url, "{not json");
  assert.equal(bad.status, 200);
  assert.equal(((await bad.json()) as { error: { code: number } }).error.code, -32700);
});
