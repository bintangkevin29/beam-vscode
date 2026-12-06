import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type * as acp from "@agentclientprotocol/sdk";

export const ASK_SERVER = "beam";
export const ASK_TOOL = "ask_user";
export const PRISM_TOOL = "prism_review";

/** The CLI puts this into the agent's context once per session (`mcpInstructions`), so keep it short. */
const INSTRUCTIONS = "Interview the user with ask_user whenever a requirement, a choice or an input is unclear or has more than one reasonable answer, and to confirm before you act ('Should I apply it?' gets the options Yes and No). Never end a reply with a question in plain text. In Plan mode, ask first, then write the plan. Never assume or guess what the user wants, and never ask in plain text: call ask_user. Skip it only for what you can settle by reading the code. Ask all open questions in one call, then end your turn. Use prism_review when the user asks for a review with Prism.";

const TOOL = {
  name: ASK_TOOL,
  description: "Interview the user: ask 1-4 multiple-choice questions, including a yes/no confirmation before you act. The user can also type an answer of their own, so skip an 'Other' option. The card shows only the title and the questions: before the call, write in your reply what you found, what each option would change and why you ask, and make each prompt clear on its own. Call it whenever you would otherwise assume, guess or ask in plain text, most of all in Plan mode before you write the plan. It returns at once: after the call, end your turn without more tool calls. The user's answer arrives as the next message.",
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string" },
      questions: {
        type: "array",
        minItems: 1,
        maxItems: 4,
        items: {
          type: "object",
          properties: {
            prompt: { type: "string" },
            // Plain string options avoid objects nested inside a second array, which Gemini's untyped CallDynamicTool serializer corrupts to false.
            options: { type: "array", minItems: 2, items: { type: "string" } },
            allowMultiple: { type: "boolean" },
          },
          required: ["prompt", "options"],
        },
      },
    },
    required: ["questions"],
  },
};

const PRISM = {
  name: PRISM_TOOL,
  description:
    "Run Prism, beam's code review, in the chat. Pass `target` when the user says what to review, or `base` (and `head`) to review a branch against another, and `pickModel: true` only when the user asks to choose the model. \"Review the current branch against master\" is `{ base: \"master\" }`. With a target or base and no pickModel, the review starts on this chat's model when your turn ends; otherwise the user picks in the chat. It returns at once: after the call, end your turn without more tool calls. The findings arrive as a later message.",
  inputSchema: {
    type: "object",
    properties: {
      target: {
        type: "string",
        description: 'What to review: "uncommitted" (the current diff), "branch" (the unpushed commits and the uncommitted changes), or a GitLab merge request as its URL or number (231). Leave it out when the user did not say.',
      },
      base: { type: "string", description: 'The branch to compare against, e.g. "master" or "origin/main". Reviews what the branch changed since it left this one, like a merge request. Wins over `target`.' },
      head: { type: "string", description: "The branch to review against `base`. Leave it out for the current branch (its uncommitted changes count too)." },
      remote: { type: "string", description: 'The git remote of a merge request `target`, e.g. "upstream". Pass it only when the user names one.' },
      pickModel: { type: "boolean", description: "True only when the user asks to pick the model." },
    },
  },
};

export interface AskResult {
  text: string;
  isError?: boolean;
}

export interface AskServer {
  /** The `mcpServers` entry that connects one chat's session to this server. */
  entry(chatId: string): acp.McpServer;
  close(): void;
}

const MAX_BODY = 1_000_000;

function end(response: ServerResponse, status: number, headers?: Record<string, string>): void {
  response.writeHead(status, headers);
  response.end();
}

function reply(response: ServerResponse, id: unknown, result?: unknown, error?: { code: number; message: string }): void {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ jsonrpc: "2.0", id, ...(error ? { error } : { result }) }));
}

/** `onAsk` and `onPrism` run for each `tools/call` of their tool. They must return at once; they never wait for the user. */
export async function startAskServer(onAsk: (chatId: string, args: unknown) => AskResult, onPrism: (chatId: string, args: unknown) => AskResult): Promise<AskServer> {
  const token = randomBytes(24).toString("hex");

  async function serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.headers.authorization !== `Bearer ${token}`) return end(response, 401);
    const chatId = /^\/chat\/([^/?#]+)/.exec(request.url ?? "")?.[1];
    if (!chatId) return end(response, 404);
    if (request.method !== "POST") return end(response, 405, { allow: "POST" });
    request.setEncoding("utf8");
    let body = "";
    for await (const chunk of request) {
      body += chunk;
      if (body.length > MAX_BODY) return end(response, 413);
    }
    let message: { id?: string | number; method?: string; params?: Record<string, unknown> };
    try {
      message = JSON.parse(body);
      if (!message || typeof message !== "object" || Array.isArray(message)) throw new Error("not an object");
    } catch {
      return reply(response, null, undefined, { code: -32700, message: "Parse error" });
    }
    // A notification (for example `notifications/initialized`) has no ID and gets no answer.
    if (message.id === undefined) return end(response, 202);
    const { id, method, params } = message;
    switch (method) {
      case "initialize":
        return reply(response, id, { protocolVersion: typeof params?.protocolVersion === "string" ? params.protocolVersion : "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: ASK_SERVER, version: "1" }, instructions: INSTRUCTIONS });
      case "ping":
        return reply(response, id, {});
      case "tools/list":
        return reply(response, id, { tools: [TOOL, PRISM] });
      case "tools/call": {
        const call = params?.name === ASK_TOOL ? onAsk : params?.name === PRISM_TOOL ? onPrism : undefined;
        if (!call) return reply(response, id, undefined, { code: -32602, message: "Unknown tool" });
        const { text, isError } = call(decodeURIComponent(chatId), params?.arguments);
        return reply(response, id, { content: [{ type: "text", text }], ...(isError ? { isError } : {}) });
      }
      default:
        return reply(response, id, undefined, { code: -32601, message: "Method not found" });
    }
  }

  const server = createServer((request, response) => {
    serve(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  // The server must never keep a process (a test run) alive.
  server.unref();
  const { port } = server.address() as AddressInfo;
  return {
    entry: (chatId) => ({ type: "http", name: ASK_SERVER, url: `http://127.0.0.1:${port}/chat/${encodeURIComponent(chatId)}`, headers: [{ name: "Authorization", value: `Bearer ${token}` }] }),
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
