import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { GitlabError, getMergeRequest, listMergeRequests, parseMergeRequest, parseMergeRequests, parseRemote, pickRemote } from "../src/gitlab";

test("the remote of a merge request: the named one, the one of the project, the only one, else the saved pick", () => {
  const fork = { name: "fork", origin: "https://gitlab", project: "me/app" };
  const upstream = { name: "upstream", origin: "https://gitlab", project: "team/app" };
  assert.equal(pickRemote([fork], undefined), fork);
  assert.equal(pickRemote([fork, upstream]), undefined, "several remotes ask");
  assert.equal(pickRemote([fork, upstream], undefined, undefined, "upstream"), upstream);
  assert.equal(pickRemote([fork, upstream], undefined, undefined, "gone"), undefined);
  assert.equal(pickRemote([fork, upstream], "fork", undefined, "upstream"), fork);
  assert.equal(pickRemote([fork, upstream], "nope"), undefined);
  assert.equal(pickRemote([fork, upstream], undefined, "Team/App", "fork"), upstream);
  assert.equal(pickRemote([fork], undefined, "other/app"), undefined);
});

test("a remote URL gives the server and the project, whatever the form", () => {
  assert.deepEqual(parseRemote("https://user@gitlab.example.com/team/app.git"), { origin: "https://gitlab.example.com", project: "team/app" });
  assert.deepEqual(parseRemote("git@gitlab.example.com:team/app.git"), { origin: "https://gitlab.example.com", project: "team/app" });
  assert.deepEqual(parseRemote("ssh://git@gitlab.example.com:2222/a/b/c.git"), { origin: "https://gitlab.example.com", project: "a/b/c" });
  assert.deepEqual(parseRemote("http://gitlab.local:8080/team/app/"), { origin: "http://gitlab.local:8080", project: "team/app" });
  assert.equal(parseRemote("https://gitlab/onlyone"), undefined);
  assert.equal(parseRemote("not a url"), undefined);
});

test("merge requests are read leniently, and the diff refs fall back to start_sha", () => {
  assert.deepEqual(parseMergeRequests([{ iid: 7, title: "Fix", author: { username: "ana" }, source_branch: "fix", target_branch: "main", draft: true, updated_at: "2026-10-28T01:00:00Z" }, null, { iid: "x" }]), [{ iid: 7, title: "Fix", author: "ana", source: "fix", target: "main", draft: true, updated: "2026-10-28T01:00:00Z" }]);
  assert.deepEqual(parseMergeRequests({ message: "nope" }), []);
  const detail = { title: "Fix", description: "Why.", source_branch: "fix", target_branch: "main", diff_refs: { base_sha: null, start_sha: "aaa", head_sha: "bbb" } };
  assert.deepEqual(parseMergeRequest(detail), { title: "Fix", description: "Why.", source: "fix", target: "main", base: "aaa", head: "bbb" });
  assert.throws(() => parseMergeRequest({ ...detail, diff_refs: null }), GitlabError);
});

let server: Server | undefined;
after(() => server?.close());

test("the token goes in a header, and the server's status becomes a plain message", async () => {
  const seen: string[] = [];
  server = createServer((request, response) => {
    seen.push(`${request.url} ${request.headers["private-token"]}`);
    if (request.headers["private-token"] === "bad") return void response.writeHead(401).end();
    if (request.url?.includes("missing")) return void response.writeHead(404).end();
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(request.url?.includes("/merge_requests/5") ? { title: "T", diff_refs: { base_sha: "b", head_sha: "h" } } : [{ iid: 1, title: "One" }]));
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server!.once("listening", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const list = await listMergeRequests({ origin, project: "g/p" }, "good");
  assert.equal(list[0]?.title, "One");
  assert.equal(seen[0], "/api/v4/projects/g%2Fp/merge_requests?state=opened&order_by=updated_at&per_page=50 good");
  assert.equal((await getMergeRequest({ origin, project: "g/p" }, "good", 5)).head, "h");
  await assert.rejects(listMergeRequests({ origin, project: "g/p" }, "bad"), /rejected the token/);
  await assert.rejects(listMergeRequests({ origin, project: "g/missing" }, "good"), /no project g\/missing/);
  await assert.rejects(listMergeRequests({ origin: "http://127.0.0.1:1", project: "g/p" }, "good"), /couldn't reach http:\/\/127\.0\.0\.1:1/);
});
