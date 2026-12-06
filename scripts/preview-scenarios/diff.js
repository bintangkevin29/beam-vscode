// Replaces the sample chat "c1" with a reply that has diff blocks: a Markdown file whose lines share little (no word highlight), a TypeScript change with two hunks and changed words, a git diff of several files (new, deleted, renamed, binary), a diff without headers, and a long diff that collapses.
// Load it with `?scenario=diff`. `stream=1` streams the reply in chunks, to see a diff that is still arriving.
(() => {
  const params = new URLSearchParams(location.search);
  const streaming = params.get("stream") === "1";

  const markdownDiff = [
    "--- a/apps/pemweb-v2/AGENTS.md",
    "+++ b/apps/pemweb-v2/AGENTS.md",
    "@@ -121,4 +121,4 @@",
    " ## Sibling repos",
    " ",
    " - `../vulcan` — the React Native host app that opens this microsite in a WebView and passes the session token.",
    "-- `../digimon-webapp` — the older implementation of this same KYC flow, kept for reference until the migration ends.",
    "+- Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.",
  ].join("\n");

  const tsDiff = [
    "diff --git a/src/middleware/auth.ts b/src/middleware/auth.ts",
    "index 3f2a1c4..9be07d2 100644",
    "--- a/src/middleware/auth.ts",
    "+++ b/src/middleware/auth.ts",
    "@@ -12,9 +12,10 @@ export async function requireAuth(req: Request, res: Response, next: NextFunction) {",
    "   const token = req.headers.authorization?.slice(7);",
    "   if (!token) return res.status(401).end();",
    "   const claims = await verify(token);",
    "-  const cached = tokenCache.get(claims.sid);",
    "-  if (cached && cached.jti !== claims.jti) return res.status(401).end();",
    "+  const key = `${claims.sid}:${claims.jti}`;",
    "+  const cached = tokenCache.get(key);",
    "+  if (cached?.revoked) return res.status(401).end();",
    "   req.user = claims;",
    "   next();",
    " }",
    "@@ -48,7 +49,7 @@ export function clearCache() {",
    " ",
    " /** Entries expire after five minutes. */",
    "-const TTL_MS = 5 * 60 * 1000;",
    "+const TTL_MS = 10 * 60 * 1000;",
    " export const tokenCache = new LruCache<string, Entry>({ max: 5000, ttl: TTL_MS });",
    " ",
    " function log(message: string) {",
  ].join("\n");

  const gitDiff = [
    "diff --git a/src/auth/refresh.ts b/src/auth/refresh.ts",
    "new file mode 100644",
    "index 0000000..e69de29",
    "--- /dev/null",
    "+++ b/src/auth/refresh.ts",
    "@@ -0,0 +1,5 @@",
    '+import { tokenCache } from "../middleware/auth";',
    "+",
    "+export function revoke(sid: string, jti: string): void {",
    "+  tokenCache.set(`${sid}:${jti}`, { revoked: true });",
    "+}",
    "diff --git a/src/legacy/auth-v1.ts b/src/legacy/auth-v1.ts",
    "deleted file mode 100644",
    "--- a/src/legacy/auth-v1.ts",
    "+++ /dev/null",
    "@@ -1,3 +0,0 @@",
    '-import { sign } from "jsonwebtoken";',
    "-",
    "-export const legacySign = (payload: object) => sign(payload, process.env.SECRET!);",
    "diff --git a/docs/auth.md b/docs/security/auth.md",
    "similarity index 92%",
    "rename from docs/auth.md",
    "rename to docs/security/auth.md",
    "@@ -3,3 +3,3 @@",
    " ## Tokens",
    "-Tokens are cached by session ID.",
    "+Tokens are cached by session ID and token ID.",
    " A refresh revokes the old token.",
    "diff --git a/media/logo.png b/media/logo.png",
    "Binary files a/media/logo.png and b/media/logo.png differ",
  ].join("\n");

  const looseDiff = ["function total(items) {", "-  return items.length;", "+  return items.reduce((sum, item) => sum + item.price, 0);", "}"].join("\n");

  const longDiff = [
    "--- a/package.json",
    "+++ b/package.json",
    "@@ -1,40 +1,40 @@",
    ...Array.from({ length: 40 }, (_, index) => {
      const line = `   "dependency-${String(index + 1).padStart(2, "0")}": "^1.${index}.0",`;
      return index % 9 === 4 ? `-${line.slice(1)}\n+${line.slice(1).replace(`^1.${index}.0`, `^2.${index}.1`)}` : line;
    }),
  ].join("\n");

  const reply = [
    "This replaces line 124 of `apps/pemweb-v2/AGENTS.md`, the `../digimon-webapp` bullet under \"Sibling repos\", with Lorem ipsum. I haven't changed the file yet.",
    "",
    "```diff",
    markdownDiff,
    "```",
    "",
    "The cache key now includes the token ID, so a refreshed token gets its own entry:",
    "",
    "```diff",
    tsDiff,
    "```",
    "",
    "The whole change, as `git diff` shows it:",
    "",
    "```diff",
    gitDiff,
    "```",
    "",
    "A diff without headers:",
    "",
    "```diff",
    looseDiff,
    "```",
    "",
    "And a long one:",
    "",
    "```diff",
    longDiff,
    "```",
    "",
    "A plain block for comparison:",
    "",
    "```ts",
    "export const TTL_MS = 10 * 60 * 1000; // a long comment that runs past the edge of a narrow panel, to try the wrap button",
    "```",
  ].join("\n");

  window.beamScenarios.push(() => {
    clearInterval(timers.get("c1"));
    timers.delete("c1");
    sendChat("c1", { type: "reset" });
    sendChat("c1", { type: "user", text: "Show me the change to the sibling repos list as a diff, and the auth fix." });
    if (!streaming) {
      sendChat("c1", { type: "chunk", text: reply });
      sendChat("c1", { type: "turn-end", stopReason: "end_turn" });
      setStatus("c1", "idle", { last: "Done" });
      return;
    }
    setStatus("c1", "running", { last: "Working…" });
    stream("c1", reply, () => {
      sendChat("c1", { type: "turn-end", stopReason: "end_turn" });
      setStatus("c1", "idle", { last: "Done" });
    });
  });
})();
