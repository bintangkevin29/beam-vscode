// Review wizard scenario: `&scenario=review`. Clicks the header's eye button after 300 ms (`&tabs=2` clicks it again after 600 ms: a second Prism tab; the preview shares one run between tabs). `&phase=pick|running|done|error` starts at that step (default pick; `step=prepare|review|verify` picks the running step), `&token=1` starts with a GitLab token, `&local=0` has no local changes, `&gitlab=0` has no GitLab remote, `&remotes=2` has two remotes and asks for one, `&branches=0` has no branches for the Branches tab (git found none), `&mr=slow|error` makes the merge request list slow or fail, `&how=1` opens the "How does Prism work?" dialog, `&loading=1` shows the pick step with "Reading the changes…" for 1.5 s first. The preview plays the extension: Start walks through the steps in 2 s each (the review and verify steps show sample activity lines), Cancel goes back, a model pick is kept, "Add token…" stores a token and loads the list.
window.beamScenarios.push(() => {
  const params = new URLSearchParams(location.search);
  const phase = params.get("phase") ?? "pick";
  const sample = {
    advice: "fix",
    subject: "Merge request !42: Fix the login redirect",
    findings: [
      { id: "F2", file: "src/auth/redirect.ts", startLine: 18, endLine: 24, severity: "high", kind: "defect", title: "The redirect trusts the `next` query parameter", detail: "`redirectTo` passes `next` to `window.location` with no check, so a link such as `/login?next=https://evil.example` sends a signed-in user to another site. Only relative paths should pass.", confidence: 0.9, verdict: "uncertain", reason: "The check on line 12 only covers the `/admin` prefix." },
      { id: "F1", file: "src/auth/session.ts", startLine: 61, endLine: 61, severity: "medium", kind: "test", title: "No test covers an expired session", detail: "The new branch for `expiresAt < now` has no test, so a change to the clock handling would pass unnoticed.", confidence: 0.7, verdict: "confirmed", reason: "`session.test.ts` has no expiry case." },
      { id: "F4", file: "README.md", startLine: 30, endLine: 33, severity: "low", kind: "documentation", title: "The login section still names the old route", detail: "The README says `/signin`; the change renamed the route to `/login`.", confidence: 0.8 },
    ],
    dropped: [{ id: "F3", title: "Unused import", reason: "The import is used on line 4 of `redirect.ts`." }],
  };
  const sampleRequests = [
    { iid: 42, title: "Fix the login redirect", author: "ana", source: "fix/login-redirect", target: "main", draft: false, updated: new Date(Date.now() - 3 * 3600_000).toISOString() },
    { iid: 41, title: "Draft: Move the session store to Redis", author: "budi", source: "feat/redis-session", target: "main", draft: true, updated: new Date(Date.now() - 30 * 3600_000).toISOString() },
    { iid: 38, title: "Bump the SDK to 5.2", author: "citra", source: "chore/sdk-5-2", target: "release/2.4", draft: false, updated: new Date(Date.now() - 9 * 86400_000).toISOString() },
  ];
  let token = params.get("token") === "1";
  let remote = params.get("remotes") === "2" ? undefined : "origin";
  let models = {};
  let run;
  const pick = (extra = {}) => ({
    phase: "pick",
    models,
    local: params.get("local") === "0" ? {} : { uncommitted: "3 files changed, 1 untracked file", branch: { upstream: "origin/main", detail: "9 files changed, 214 insertions(+), 40 deletions(-)" } },
    gitlab: params.get("gitlab") === "0" || !remote ? null : { host: "gitlab.example.com", project: remote === "origin" ? "team/beam" : "me/beam", remote, token },
    ...(params.get("remotes") === "2" ? { remotes: ["origin", "fork"] } : {}),
    ...(params.get("branches") === "0" ? {} : { branches: { current: "feat/login-redirect", list: ["feat/login-redirect", "main", "fix/session-expiry", "origin/feat/login-redirect", "origin/main", "origin/release/2.4"], base: "origin/main" } }),
    ...extra,
  });
  const loadList = () => {
    if (!token || !remote || params.get("gitlab") === "0") return;
    const base = pick();
    if (params.get("mr") === "slow") return show(base);
    setTimeout(() => show(pick({ gitlab: { ...base.gitlab, ...(params.get("mr") === "error" ? { error: "GitLab rejected the token. Set a new one with the read_api scope." } : { requests: sampleRequests }) } })), 500);
  };
  let id = "prism-1";
  let count = 0;
  let last;
  const show = (state) => send({ type: "review", reviewId: id, state: (last = state), front: true });
  const activities = ["Thinking", "Reading src/auth/redirect.ts", "Searching redirectTo", "Writing the answer"];
  const step = (name, checkout, started, subject = checkout ? "Merge request !42: Fix the login redirect" : "Uncommitted changes") => {
    const facts = checkout
      ? [["Reviewing", "Branch fix/login-redirect"], ["Against", "main, at merge base 3f9c2ab01d"], ["Changes", "4 files changed, 38 insertions(+), 6 deletions(-)"]]
      : [["Reviewing", "Staged, unstaged and new files"], ["Against", "HEAD, the last commit"], ["Changes", "3 files changed, 12 insertions(+), 2 deletions(-), 1 untracked file"]];
    const state = { phase: "running", subject, step: name, started, checkout, ...(name === "prepare" ? {} : { facts }) };
    show(state);
    if (name === "prepare") return;
    activities.forEach((activity, index) => setTimeout(() => last === undefined || last.phase !== "running" || last.step !== name || show({ ...state, activity }), 400 * (index + 1)));
  };
  window.beamReview = (message) => {
    if (message.type === "review-open") {
      id = message.reviewId ?? `prism-${++count}`;
      if (message.fresh || !run) {
        if (params.get("loading") === "1") {
          show(pick({ loading: true, local: {}, gitlab: null }));
          return setTimeout(() => (show(pick()), loadList()), 1500);
        }
        show(pick());
        loadList();
      } else if (last) show(last);
    }
    if (message.type === "review-model") {
      const { [message.role]: _old, ...rest } = models;
      models = message.model ? { ...rest, [message.role]: { model: message.model, values: message.level ? { [message.level.id]: message.level.value } : {} } } : rest;
      show(pick());
      loadList();
    }
    if (message.type === "review-remote") {
      remote = message.remote;
      show(pick());
      loadList();
    }
    if (message.type === "set-gitlab-token") {
      token = true;
      show(pick());
      loadList();
    }
    if (message.type === "clear-gitlab-token") {
      token = false;
      show(pick());
    }
    if (message.type === "review-start") {
      const { source } = message;
      const checkout = source.kind === "mr" || (source.kind === "compare" && Boolean(source.head));
      const subject = source.kind === "compare" ? (source.head ? `${source.head} against ${source.base}` : `${last?.branches?.current ?? "the current branch"} against ${source.base}, and uncommitted changes`) : undefined;
      const started = Date.now();
      const order = checkout ? ["prepare", "review", "verify"] : ["review", "verify"];
      let at = 0;
      step(order[0], checkout, started, subject);
      run = setInterval(() => {
        at += 1;
        if (at < order.length) return step(order[at], checkout, started, subject);
        clearInterval(run);
        run = undefined;
        show({ phase: "done", result: { ...sample, ...(subject ? { subject } : checkout ? {} : { subject: "Uncommitted changes" }) } });
      }, 2000);
    }
    if (message.type === "review-cancel") {
      clearInterval(run);
      run = undefined;
      show(pick());
      loadList();
    }
    if (message.type === "review-send") send({ type: "attach", attachments: [{ kind: "text", uri: "beam:review", text: "Code review of the uncommitted changes.", detail: sample.subject }] });
  };
  setTimeout(() => {
    document.querySelector('button[aria-label="Prism"]')?.click();
    if (params.get("tabs") === "2") setTimeout(() => document.querySelector('button[aria-label="Prism"]')?.click(), 300);
    if (phase === "running") step(params.get("step") ?? "review", params.get("step") === "prepare", Date.now() - 83_000);
    if (phase === "done") show({ phase: "done", result: sample });
    if (params.get("how") === "1") setTimeout(() => document.querySelector(".review .settings-head .btn.ghost")?.click(), 300);
    if (phase === "error") show(pick({ error: "The Cursor CLI did not switch to Ask mode, so beam stopped the review before the agent could change files." }));
  }, 300);
});
