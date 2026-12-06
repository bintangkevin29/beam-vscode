const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vscode = require("vscode");

async function waitFor(find, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const found = find();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return undefined;
}

/** Feeds `ChatController` the updates of two edits in a temp repository, so no file in the agent root changes. A third file changes without a tool call, as with a shell command. No prompt is sent. */
async function editReview(chat, posted) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "beam-it-review-"));
  try {
    const git = (...args) => execFileSync("git", ["-c", "user.email=it@beam", "-c", "user.name=it", ...args], { cwd: repo });
    const edited = path.join(repo, "edited.txt");
    const created = path.join(repo, "created.txt");
    const generated = path.join(repo, "generated.txt");
    fs.writeFileSync(edited, "before\n");
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "init");

    const active = chat.activeChat();
    active.review = await chat.startReview(active, repo);
    const update = (fields) => chat.onUpdate({ sessionId: active.sessionId, update: fields });
    for (const [id, file] of [["it-edit", edited], ["it-new", created]]) {
      update({ sessionUpdate: "tool_call", toolCallId: id, title: "Edit File", kind: "edit", status: "pending", rawInput: {} });
      update({ sessionUpdate: "tool_call_update", toolCallId: id, title: `Edit \`${file}\``, locations: [{ path: file }], rawInput: { path: file } });
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    fs.writeFileSync(edited, "after\n");
    fs.writeFileSync(created, "new\n");
    fs.writeFileSync(generated, "generated\n");
    update({ sessionUpdate: "tool_call_update", toolCallId: "it-edit", status: "completed" });
    update({ sessionUpdate: "tool_call_update", toolCallId: "it-new", status: "completed", content: [{ type: "diff", path: created, oldText: null, newText: "new\n" }] });
    const mark = posted.length;
    await chat.finishReview(active);
    const changes = posted.slice(mark).find((message) => message.type === "changes");
    const turn = changes && changes.turn;
    const editCard = posted.findLast((message) => message.type === "tool" && message.id === "it-edit");

    await chat.openDiff(turn, edited);
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    const diff = tab && tab.input instanceof vscode.TabInputTextDiff ? tab.input : undefined;
    const diffLeft = diff && (await vscode.workspace.openTextDocument(diff.original)).getText();
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");

    // One file at a time: a revert of several files asks for confirmation in a modal dialog.
    await chat.writeBack(active.id, turn, [edited], "revert");
    await chat.writeBack(active.id, turn, [created], "revert");
    await chat.writeBack(active.id, turn, [generated], "revert");
    const revertedText = fs.readFileSync(edited, "utf8");
    const createdAfterRevert = fs.existsSync(created);
    const generatedAfterRevert = fs.existsSync(generated);
    await chat.writeBack(active.id, turn, [edited], "reapply");
    const last = posted.filter((message) => message.type === "changes" && message.turn === turn).at(-1);
    return {
      turn,
      editTurn: editCard && editCard.turn,
      files: changes ? changes.files.map((file) => `${path.basename(file.path)} ${file.source} ${file.status} +${file.added} -${file.removed}`) : [],
      diffLeft,
      diffRight: diff && diff.modified.fsPath === edited,
      revertedText,
      createdAfterRevert,
      generatedAfterRevert,
      reappliedText: fs.readFileSync(edited, "utf8"),
      finalStates: last ? last.files.map((file) => `${path.basename(file.path)} reverted=${file.reverted}`) : [],
    };
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

/** A selection, a problem of a test diagnostic collection and a real terminal command become text attachments. No prompt is sent, and no file changes. */
async function textContext(chat, posted, rootPath) {
  const attached = (mark) => {
    const message = posted.slice(mark).find((candidate) => candidate.type === "attach");
    return message && message.attachments[0];
  };
  const inserted = (mark) => posted.slice(mark).find((candidate) => candidate.type === "insert");
  const result = {};

  const editor = await vscode.window.showTextDocument(vscode.Uri.file(path.join(rootPath, "package.json")), { preview: true });
  editor.selection = new vscode.Selection(0, 0, 2, 0);
  let mark = posted.length;
  await chat.addSelection();
  const insert = inserted(mark);
  const selection = insert && insert.attachment;
  result.selectionToken = insert && insert.text;
  result.selectionUri = selection && selection.uri.replace(vscode.Uri.file(rootPath).toString(), "<root>");
  result.selectionText = Boolean(selection) && selection.text === editor.document.getText(new vscode.Range(0, 0, 2, 0));
  await vscode.commands.executeCommand("workbench.action.closeActiveEditor");

  const diagnostics = vscode.languages.createDiagnosticCollection("beam-it");
  diagnostics.set(vscode.Uri.file(path.join(rootPath, "beam-it-missing.ts")), [new vscode.Diagnostic(new vscode.Range(2, 4, 2, 9), "beam integration problem", vscode.DiagnosticSeverity.Error)]);
  mark = posted.length;
  await chat.handle({ type: "add-context", source: "problems" });
  const problems = attached(mark);
  result.problemLine = problems && problems.text.split("\n").find((line) => line.includes("beam integration problem"));
  diagnostics.dispose();

  const terminal = vscode.window.createTerminal({ name: "beam-it", cwd: rootPath });
  try {
    const integration = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(terminal.shellIntegration), 15_000);
      const subscription = vscode.window.onDidChangeTerminalShellIntegration((event) => {
        if (event.terminal !== terminal) return;
        clearTimeout(timer);
        subscription.dispose();
        resolve(event.shellIntegration);
      });
    });
    result.shellIntegration = Boolean(integration);
    if (!integration) return result;
    // A person types at a ready prompt. A command sent at once started before the prompt in one run, so its output had the prompt and its command line was empty.
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    // As if typed. `executeCommand` sends Ctrl+C first, which ends an empty command with exit code 130.
    terminal.sendText("echo beam-terminal-ok");
    // The `@` list shows the command's state. The end event can report an empty command line, so the test does not match it.
    let option;
    for (let requestId = 9002, end = Date.now() + 15_000; !option && Date.now() < end; requestId++) {
      mark = posted.length;
      await chat.handle({ type: "search-files", requestId, query: "" });
      const results = posted.slice(mark).find((message) => message.type === "file-results" && message.requestId === requestId);
      result.diffOption = Boolean(results) && results.contexts.some((context) => context.source === "diff");
      option = results && results.contexts.find((context) => context.source === "terminal" && !context.detail.endsWith("still running"));
      if (!option) await new Promise((resolve) => setTimeout(resolve, 300));
    }
    result.terminalOption = option && option.uri;
    result.terminalDetail = option && option.detail;
    // The recorder reads the output stream asynchronously.
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (option) {
      mark = posted.length;
      await chat.handle({ type: "add-context", source: "terminal", id: option.id });
      const output = attached(mark);
      result.terminalText = output && output.text.replace(rootPath, "<root>");
      result.terminalCwd = Boolean(output) && output.text.includes(`, in ${rootPath},`);
    }
    return result;
  } finally {
    terminal.dispose();
  }
}

/** Points `beam.agentPath` at `test/fake-agent.mjs`, so no real prompt is sent. The temp profile is deleted after the run, so the setting stays. */
async function crashRecovery(chat, posted) {
  const log = path.join(os.tmpdir(), `beam-it-fake-agent-${process.pid}.jsonl`);
  fs.writeFileSync(log, "");
  const calls = () => fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  process.env.FAKE_AGENT_LOG = log;
  process.env.FAKE_AGENT_VERSION = "2026.10.14-old";
  try {
    let mark = posted.length;
    await vscode.workspace.getConfiguration("beam").update("agentPath", path.join(__dirname, "fake-agent.mjs"), vscode.ConfigurationTarget.Global);
    const versionError = await waitFor(() => posted.slice(mark).find((message) => message.type === "error"), 20_000);
    const callsWithOldVersion = calls().length;

    delete process.env.FAKE_AGENT_VERSION;
    chat.restart();
    await waitFor(() => calls().some((call) => call.method === "session/new"), 20_000);
    mark = posted.length;
    await chat.prompt("Integration test: please crash now");
    const crashTurn = posted.slice(mark);

    mark = posted.length;
    await chat.prompt("Integration test: hello again");
    const next = posted.slice(mark);
    const all = calls();
    const pids = [...new Set(all.map((call) => call.pid))];
    const crashed = all.find((call) => call.method === "session/prompt");
    const loaded = all.find((call) => call.method === "session/load");
    const nextText = next.filter((message) => message.type === "chunk").map((message) => message.text).join("");
    return {
      versionError: versionError && versionError.message,
      callsWithOldVersion,
      crashText: crashTurn.filter((message) => message.type === "chunk").map((message) => message.text).join(""),
      crashError: (crashTurn.find((message) => message.type === "error") || {}).message,
      crashStatus: crashTurn.filter((message) => message.type === "state").at(-1)?.status,
      processes: pids.length,
      secondProcess: all.filter((call) => call.pid === pids.at(-1) && call.method).map((call) => call.method),
      loadedCrashedSession: Boolean(loaded && crashed && loaded.params.sessionId === crashed.params.sessionId),
      nextText,
      replayShown: next.some((message) => message.type === "user" && message.text === "replayed message") || nextText.includes("replayed reply"),
      nextErrors: next.filter((message) => message.type === "error").map((message) => message.message),
    };
  } finally {
    delete process.env.FAKE_AGENT_LOG;
    delete process.env.FAKE_AGENT_VERSION;
    fs.rmSync(log, { force: true });
  }
}

/**
 * Several chats in one process, with the fake CLI (`beam.agentPath` is still `test/fake-agent.mjs` after the crash recovery step). No real prompt is sent.
 * The fake holds a "slow" turn for FAKE_AGENT_SLOW_MS, and asks for permission when the prompt says "permission".
 */
async function multiChat(chat, posted) {
  const log = path.join(os.tmpdir(), `beam-it-multi-${process.pid}.jsonl`);
  fs.writeFileSync(log, "");
  process.env.FAKE_AGENT_LOG = log;
  process.env.FAKE_AGENT_SLOW_MS = "2000";
  try {
    const summaries = () => chat.summaries();
    const summary = (id) => summaries().find((candidate) => candidate.id === id);
    const hasSession = (id) => Boolean(summary(id) && summary(id).sessionId);
    const chunks = (id, from = 0) => posted.slice(from).filter((message) => message.type === "chunk" && message.chatId === id).map((message) => message.text).join("");

    chat.restart();
    const first = chat.activeChat().id;
    await waitFor(() => hasSession(first), 30_000);
    const second = chat.openChat().id;
    await waitFor(() => hasSession(second), 30_000);
    const activeIsSecond = posted.findLast((message) => message.type === "chats").active === second;

    // Both chats work at the same time. The second tab is active, the first is in the background.
    const turns = [chat.prompt("slow first question", [], first), chat.prompt("slow second question", [], second)];
    const bothRunning = Boolean(await waitFor(() => summary(first).status === "running" && summary(second).status === "running", 15_000));
    const titles = [summary(first).title, summary(second).title];
    await Promise.all(turns);
    const texts = [chunks(first), chunks(second)];
    const firstUnreadAfterTurn = summary(first).unread;
    chat.switchChat(first);
    const firstUnreadAfterSwitch = summary(first).unread;
    const activeAfterSwitch = posted.findLast((message) => message.type === "chats").active;

    // A permission request of the chat in the background.
    const permissionMark = posted.length;
    const permissionTurn = chat.prompt("ask for permission", [], second);
    const request = await waitFor(() => posted.slice(permissionMark).find((message) => message.type === "permission" && message.chatId === second), 15_000);
    await waitFor(() => summary(second).waiting, 15_000);
    const waitingLast = summary(second).last;
    await chat.handle({ type: "permission", chatId: second, id: request.id, optionId: "allow-once" });
    await permissionTurn;
    const permissionReply = chunks(second, permissionMark);
    const waitingAfterAnswer = summary(second).waiting;

    // Closing a chat leaves the other one, closing the last chat leaves a new one.
    const pids = [...new Set(fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line).pid))];
    const closeMark = posted.length;
    await chat.handle({ type: "close-chat", chatId: first });
    const afterClose = summaries().map((candidate) => candidate.id);
    const activeAfterClose = posted.findLast((message) => message.type === "chats").active;
    await chat.handle({ type: "close-chat", chatId: second });
    const afterLastClose = summaries().map((candidate) => candidate.id);
    const noMessagesFromClosedChat = !posted.slice(closeMark).some((message) => message.chatId === first || message.chatId === second);

    // The cap: another chat is refused with a message, and nothing breaks.
    while (summaries().length < 8) chat.openChat();
    const full = summaries().length;
    await chat.handle({ type: "open-chat" });
    return {
      ids: [first, second],
      processes: pids.length,
      activeIsSecond,
      bothRunning,
      titles,
      texts,
      firstUnreadAfterTurn,
      firstUnreadAfterSwitch,
      activeAfterSwitch,
      waitingLast,
      permissionReply,
      waitingAfterAnswer,
      afterClose,
      activeAfterClose,
      afterLastClose,
      noMessagesFromClosedChat,
      cap: [full, summaries().length],
    };
  } finally {
    delete process.env.FAKE_AGENT_LOG;
    delete process.env.FAKE_AGENT_SLOW_MS;
    fs.rmSync(log, { force: true });
  }
}

exports.run = async function run() {
  const resultPath = process.env.BEAM_INTEGRATION_RESULT || "/tmp/beam-integration.json";
  const result = { ok: false, steps: [] };
  const step = (name, data = {}) => result.steps.push({ name, ...data });

  try {
    const api = await vscode.extensions.getExtension("beam-dev.beam").activate();
    step("activated");
    step("root", {
      folders: (vscode.workspace.workspaceFolders || []).map((folder) => folder.uri.fsPath),
      root: api.chat.resolveRoot(),
    });

    const posted = [];
    const subscription = api.chat.onDidPost((message) => posted.push(message));

    await vscode.commands.executeCommand("beam.openChat");
    step("chat view opened");

    // The webview asks for the theme only after React has mounted, so this message also shows that the webview script loaded.
    const themeMessage = await waitFor(() => posted.find((message) => message.type === "theme"), 20_000);
    const theme = themeMessage && themeMessage.theme;
    step("theme", {
      received: Boolean(themeMessage),
      themeName: theme && theme.name,
      themeType: theme && theme.type,
      colors: theme ? Object.keys(theme.colors).length : 0,
      tokenColors: theme ? theme.tokenColors.length : 0,
    });

    const warmUp = await waitFor(() => posted.find((message) => message.type === "state" && message.options.length), 60_000);
    step("warm-up", { options: warmUp ? warmUp.options.map((option) => option.id) : [] });

    // A fake key must replace the saved login, so the next warm-up fails with the API key buttons. No prompt is sent.
    let mark = posted.length;
    await api.chat.setApiKey("beam-integration-fake-key");
    const keyError = await waitFor(() => posted.slice(mark).find((message) => message.type === "error"), 60_000);
    const keyInState = posted.slice(mark).some((message) => message.type === "chats" && message.apiKey);
    step("fake api key", { error: keyError && keyError.message, actions: keyError && keyError.actions, keyInState });
    mark = posted.length;
    await api.chat.clearApiKey();
    const loginWarmUp = await waitFor(() => {
      const since = posted.slice(mark);
      const chatsMessage = since.filter((message) => message.type === "chats").at(-1);
      return chatsMessage && !chatsMessage.apiKey && since.find((message) => message.type === "state" && message.options.length);
    }, 60_000);
    step("api key removed", { warmedUp: Boolean(loginWarmUp) });
    const keyOk = Boolean(keyError && keyError.actions && keyError.actions.includes("clear-api-key")) && keyInState && Boolean(loginWarmUp);

    // `beam.model` is a model name. The change restarts the agent, which leaves one new chat, and the warm-up of that chat applies the setting.
    await vscode.workspace.getConfiguration("beam").update("model", "composer-2.5", vscode.ConfigurationTarget.Global);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const chatId = await waitFor(() => {
      const active = api.chat.activeChat();
      return active && active.sessionId && active.id;
    }, 60_000);
    // The cheap `fast` variant is a parameter option of the model now.
    const fastOption = (posted.findLast((message) => message.type === "state" && message.chatId === chatId) || { options: [] }).options.find((candidate) => candidate.id === "fast");
    if (fastOption) await api.chat.handle({ type: "set-option", chatId, id: "fast", value: "true" });
    step("model", { chatId, fastOption: fastOption ? fastOption.values.map((value) => value.value) : null });

    const start = posted.length;
    await api.chat.prompt("Integration test. Do not use any tools. Reply with exactly: beam-ok", [], chatId);

    const turn = posted.slice(start).filter((message) => message.chatId === chatId);
    const text = turn.filter((message) => message.type === "chunk").map((message) => message.text).join("");
    const option = (message, id) => (message.options.find((candidate) => candidate.id === id) || {}).currentValue;
    const stateMessages = turn.filter((message) => message.type === "state");
    const states = stateMessages.map((message) => `${message.status} | mode=${option(message, "mode")} | model=${option(message, "model")}`);
    const last = stateMessages.at(-1);
    step("prompt", {
      text,
      thoughtChunks: turn.filter((message) => message.type === "thought").length,
      turnEnd: turn.find((message) => message.type === "turn-end"),
      errors: turn.filter((message) => message.type === "error"),
      states: [...new Set(states)],
    });
    const modelApplied = Boolean(last) && option(last, "model") === "composer-2.5" && Boolean(option(last, "mode"));
    const rootInChats = posted.findLast((message) => message.type === "chats");
    step("chats", { root: rootInChats && rootInChats.root && rootInChats.root.path, summaries: api.chat.summaries().map((summary) => `${summary.id} ${summary.status} unread=${summary.unread} last=${summary.last}`) });

    // The CLI names the chat during the prompt. After a restart, the new agent process must replay it. No prompt is sent.
    let listed;
    for (const end = Date.now() + 30_000; !listed && Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 1000))) {
      listed = (await api.chat.listChats()).find((chat) => chat.current && chat.title);
    }
    api.chat.restart();
    mark = posted.length;
    const loadedChat = listed ? await api.chat.loadSession(listed.sessionId) : undefined;
    const replay = posted.slice(mark).filter((message) => loadedChat && message.chatId === loadedChat.id);
    const replayedUsers = replay.filter((message) => message.type === "user").map((message) => message.text);
    const replayedText = replay.filter((message) => message.type === "chunk").map((message) => message.text).join("");
    const replayStates = replay.filter((message) => message.type === "state");
    step("history", {
      title: listed && listed.title,
      users: replayedUsers,
      text: replayedText,
      errors: replay.filter((message) => message.type === "error"),
      states: [...new Set(replayStates.map((message) => `${message.status} | mode=${option(message, "mode")} | model=${option(message, "model")}`))],
      lastStatus: replayStates.at(-1)?.status,
    });
    const historyOk = Boolean(listed) && replayedUsers.some((userText) => userText.startsWith("Integration test.")) && /beam-ok/i.test(replayedText) && replayStates.at(-1)?.status === "idle";

    const review = await editReview(api.chat, posted);
    step("edit review", review);

    // The `@` search and a dropped folder, as the webview sends them. No prompt is sent.
    const rootPath = api.chat.resolveRoot().path;
    mark = posted.length;
    await api.chat.handle({ type: "search-files", requestId: 9001, query: "package.json" });
    await api.chat.handle({ type: "dropped", uris: [vscode.Uri.file(path.join(rootPath, "apps")).toString()] });
    const found = posted.slice(mark).find((message) => message.type === "file-results" && message.requestId === 9001);
    // A dropped folder becomes a token in the input box.
    const dropped = posted.slice(mark).find((message) => message.type === "insert");
    const context = {
      firstResult: found && found.files[0] && path.relative(rootPath, found.files[0].path),
      results: found ? found.files.length : 0,
      token: dropped && dropped.text,
      attached: dropped && dropped.attachment ? [`${path.relative(rootPath, dropped.attachment.path)} folder=${dropped.attachment.folder}`] : [],
    };
    step("context", context);
    const texts = await textContext(api.chat, posted, rootPath);
    step("text context", texts);
    const contextOk =
      context.firstResult === "package.json" &&
      context.attached.join(",") === "apps folder=true" &&
      context.token === "@apps/" &&
      texts.selectionToken === "@package.json:1-2" &&
      texts.selectionUri === "<root>/package.json#L1-L2" &&
      texts.selectionText &&
      texts.problemLine === "beam-it-missing.ts:3:5 error: beam integration problem" &&
      texts.shellIntegration &&
      texts.terminalDetail === "beam-it, exit code 0" &&
      texts.terminalOption === "beam:terminal?command=echo%20beam-terminal-ok" &&
      texts.diffOption &&
      /^Output of `echo beam-terminal-ok` in the VS Code terminal "beam-it"(, in <root>)?, exit code 0:\n\nbeam-terminal-ok$/.test(texts.terminalText || "");
    const reviewOk =
      review.editTurn === review.turn &&
      review.files.join(",") === "edited.txt edit modified +1 -1,created.txt edit added +1 -0,generated.txt other added +1 -0" &&
      review.diffLeft === "before\n" &&
      review.revertedText === "before\n" &&
      !review.createdAfterRevert &&
      !review.generatedAfterRevert &&
      review.reappliedText === "after\n";

    // Last, because it replaces the real CLI with the fake one.
    const crash = await crashRecovery(api.chat, posted);
    step("crash recovery", crash);
    const crashOk =
      /needs Cursor CLI .* 2026\.10\.14-old/.test(crash.versionError || "") &&
      crash.callsWithOldVersion === 0 &&
      crash.crashText === "about to crash" &&
      /^The Cursor CLI exited with code 3\. .*continues this chat/.test(crash.crashError || "") &&
      crash.crashStatus === "idle" &&
      crash.processes === 2 &&
      // After the load, the controller may set the picker values of the chat again (`session/set_config_option`), so that a crash does not change the mode or the model.
      crash.secondProcess.filter((method) => method !== "session/set_config_option").join(",") === "initialize,session/load,session/prompt" &&
      crash.secondProcess.indexOf("session/set_config_option") !== 0 &&
      crash.secondProcess.lastIndexOf("session/set_config_option") < crash.secondProcess.indexOf("session/prompt") &&
      crash.loadedCrashedSession &&
      crash.nextText === "fake reply: Integration test: hello again" &&
      !crash.replayShown &&
      crash.nextErrors.length === 0;

    // Several chats, each in its own agent process, with the fake CLI that the crash recovery step left in the settings.
    const multi = await multiChat(api.chat, posted);
    subscription.dispose();
    step("multiple chats", multi);
    const multiOk =
      multi.processes === 2 &&
      multi.activeIsSecond &&
      multi.bothRunning &&
      multi.titles.join("|") === "slow first question|slow second question" &&
      multi.texts.join("|") === "fake reply: slow first question|fake reply: slow second question" &&
      multi.firstUnreadAfterTurn === true &&
      multi.firstUnreadAfterSwitch === false &&
      multi.activeAfterSwitch === multi.ids[0] &&
      multi.waitingLast === "Wants to delete /fake/doomed.txt" &&
      multi.permissionReply === "permission: allow-once" &&
      multi.waitingAfterAnswer === false &&
      multi.afterClose.join(",") === multi.ids[1] &&
      multi.activeAfterClose === multi.ids[1] &&
      multi.afterLastClose.length === 1 &&
      !multi.ids.includes(multi.afterLastClose[0]) &&
      multi.noMessagesFromClosedChat &&
      multi.cap.join(",") === "8,8";

    result.ok = /beam-ok/i.test(text) && Boolean(theme && theme.tokenColors.length) && modelApplied && keyOk && historyOk && reviewOk && contextOk && crashOk && multiOk;
  } catch (error) {
    result.error = String((error && error.stack) || error);
  }

  fs.writeFileSync(resultPath, JSON.stringify(result, null, 2));
  if (!result.ok) throw new Error(`Integration test failed, see ${resultPath}`);
};
