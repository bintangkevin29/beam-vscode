# beam documentation

beam is a VS Code extension that adds a chat panel for Cursor's agent. beam starts the Cursor CLI in ACP mode (`agent acp`) and talks to it over the Agent Client Protocol. The main feature is the agent root: the agent can work from a folder that is not open in VS Code. A typical case is a monorepo where VS Code shows one app, but the agent must see the whole repository. On 2026-10-26 the code is a working prototype at version `0.0.1`. The product is called beam. The panel keeps several chats in agent tabs, and each chat has its own agent process, so each has its own model.

## Pages

| Reader | Read first |
| --- | --- |
| New contributor, person or agent | [AGENTS.md](../AGENTS.md) |
| Developer who builds, runs, packages or tests beam | [Development](development.md) |
| Developer who changes the code | [Architecture](architecture.md) |
| Developer who changes how beam talks to the CLI | [Cursor CLI over ACP](cursor-acp.md) |
| Tester or reviewer | [Known gaps](known-gaps.md) |
| Person who plans the next work | [Roadmap](roadmap.md) |
| Person who picks the next task | [Todo](todo.md) |
| Person who plans Claude subscription support | [Claude agent plan](claude-agent.md) |

## Reading order

1. [AGENTS.md](../AGENTS.md) for the repo rules and the CLI facts that the design depends on.
2. [Architecture](architecture.md) for the components and the prompt flow.
3. [Cursor CLI over ACP](cursor-acp.md) for the observed CLI behavior and its evidence.
4. [Known gaps](known-gaps.md) before you trust any feature.
5. [Roadmap](roadmap.md) to pick the next task.
6. [Development](development.md) whenever you need a command or a check.

## Glossary

Every page uses the term in the first column. Do not use the words in the last column.

| Term | Meaning | Do not use |
| --- | --- | --- |
| agent root | The folder the agent works from. beam starts the agent process in this folder and sends it as the session folder. | base path, base URL, agent base URL, workspace root |
| workspace folder | A folder that is open in VS Code. A multi-root workspace has more than one. | project folder |
| CLI | Cursor's command-line agent, the `agent` binary. The same binary is also available as `cursor-agent`. | harness, Cursor agent binary |
| ACP | Agent Client Protocol. JSON-RPC 2.0 messages over stdin and stdout, one message per line. | |
| agent process | One running `agent acp` child process. All chats of the panel use the same one. | server (for the agent process), backend |
| agent tab | One tab in the panel header. It shows one chat, with a status mark and the title. | chat window, session tab |
| agent process | The ACP agent process of one chat: `agent acp`, or the Claude adapter (proposed in the Claude agent plan). Each chat has its own, so the model and its parameters, and the mode, belong to the chat. | shared process, global process, main process |
| parameterized picker | The model picker mode that `clientCapabilities._meta.parameterizedModelPicker: true` selects. `model` lists plain names, and the selected model adds one option for each of its parameters. Without the flag, the CLI lists full strings such as `composer-2.5[fast=true]` (variants mode). | advanced picker, dynamic picker |
| effort, Fast | Two model parameters. The effort is the option with the category `thought_level`; its ID is `effort`, `reasoning` or `reasoning_effort`. Fast is the option `fast`, which the model menu shows as the Fast mode switch. | thinking level, turbo |
| process folder | The working directory of the agent process. | launch dir |
| session | One series of ACP turns with one session ID, created with `session/new`. | thread |
| session folder | The `cwd` value sent in `session/new`. | session root |
| chat | What the user sees in one agent tab of the panel. One chat uses one session. The panel keeps up to 8 chats open. | conversation |
| turn | One `session/prompt` request, from the user's message to the stop reason. | round |
| tool call | One action that the agent reports, such as a file search, an edit or a shell command. | step (for a tool call) |
| permission prompt | A `session/request_permission` request that asks the user to allow or reject a tool call. | approval request |
| approval mode | The `approvalMode` value in the CLI config file `~/.cursor/cli-config.json`. Seen values: `unrestricted` and `allowlist`. | run mode |
| subagent | An agent that the main agent starts with its Task tool. It has its own session ID. | worker, child agent |
| attachment | A file, folder, image or text attachment that the user adds to a message. A file, a folder and an editor selection show as a token. The other kinds show as chips. | context file, mention (for the file itself) |
| text attachment | Text from VS Code that beam sends with a message: an editor selection, the problems, the output of a terminal command or the git diff. | context item, snippet |
| token | A reference in the text of the input box or of a user message, such as `@auth.ts`, `@src/` or `@auth.ts:10-12`. It means a file, a folder or an editor selection. The text stays plain text, and a mirror behind the input box draws the highlight. | inline chip, mention (for the token), pill |
| chip | The small box that shows one attachment that has no token: an image, the problems, terminal output, the git diff, or a file whose path has whitespace. It shows above the input box or in a user message. | pill, tag |
| edit review | beam's diff and revert of the files that changed during a turn: the files of the edit tool calls and the other changes. | |
| snapshot | The copy of the agent root's working tree that beam takes with git at the start of each turn, for edit review. | checkpoint, backup |
| other change | A file that changed during a turn without an edit tool call. A shell command, the user or another program changed it; beam cannot tell which. | shell change |
| changes card | The list of the changed files of one turn, with Diff, Revert and Reapply buttons. The newest turn's card is pinned above the input box and is called the changes bar. Older cards stay in the thread. | review panel |
| subagent card | The card that shows the consecutive subagents of one turn, with a type badge, a timer, the current step, the result and a step log for each. | subagent row, worker list |
| alert | A notice that a chat in the background finished or needs approval: a toast in the panel, or a VS Code notification while the panel is hidden or the window has no focus. beam sends no OS notification. | popup, push notification |
| revert | Writing a file's contents from before the turn back to the file. Reapply writes the contents from the end of the turn back. | undo, reject |
| apply | The Apply button of a code block. beam switches to Agent mode and asks the agent to put the code into its file. | |
| extension host | The VS Code process that runs beam's extension code. | backend |
| webview | The HTML chat panel that beam shows inside VS Code. | frontend |
| agent kind | Which agent beam starts: `cursor` (the CLI) or `claude` (the Claude adapter). Proposed in the Claude agent plan; not built. | backend, provider |
| Claude adapter | `@agentclientprotocol/claude-agent-acp`: an ACP agent that runs Claude Code through the Claude Agent SDK. | Claude CLI, Zed adapter |
| Claude Code | Anthropic's command-line agent, the `claude` binary. The Claude adapter starts it. | Claude CLI |
| Claude chat | A chat whose agent kind is `claude`. Proposed; not built. | |
| probe | `scripts/probe.mts` or `scripts/rules-probe.mts`: a script that runs the CLI directly, without VS Code, to check its behavior. The Claude agent plan proposes a probe that runs the Claude adapter the same way. | spike |

## Editing rules

These rules apply to every page in `docs/`. `AGENTS.md` follows the language rules but has its own page structure.

1. **A header is a short noun phrase.** It names the topic and never states a conclusion. Wrong: "The CLI ignores the session folder for rules". Right: "Process folder and session folder".
2. **One section explains one topic.** Put related material in the section where its reader looks for it, with at most a one-line pointer elsewhere. Wrong: a list of test costs inside "Agent root resolution". Right: test costs in the Development page.
3. **Page shape.** An intro paragraph comes directly after the H1 and has no header. Every page ends with "## Related". Each Related entry is a link plus a one-line description. Put enumerable things, including checks, in tables. Wrong: "## Introduction" as the first header. Right: the intro paragraph directly after the H1, and "## Related" as the last section.
4. **Plain, literal English.** Common words, one idea per sentence, 25 words at most, active voice, simple present tense. Wrong: "Three facts carry the most weight." Right: "Three facts are the most important."
5. **No idioms or metaphors.** Check for these verbs in particular: lives, lands, walk, carries, keys on, stands, presents as, owns, goes to, reaches. Wrong: "The list lives in `agent.ts`." Right: "The list is in `agent.ts`."
6. **Glossary terms only.** Use the term from the glossary, never a synonym. Wrong: "the base path of the agent". Right: "the agent root".
7. **At most one inline link per section**, and only when the reader must open it to continue. Put every other link in Related. The routing table and the reading order on this page are the exceptions. Wrong: three inline links in one paragraph. Right: one inline link that the reader needs, with the other links in "## Related".
8. **Label unverified claims.** Write UNVERIFIED in capitals. Never write "should work". Wrong: "API keys should work in ACP mode." Right: "API keys in ACP mode: UNVERIFIED with a valid key."
9. **Write gaps on the gaps page.** Other pages state the effect in one line and link to the Known gaps page. Never soften a gap. Wrong: a paragraph on the Architecture page that explains why `--add-dir` is untested. Right: "Whether the CLI uses `--add-dir` in ACP mode is UNVERIFIED; see Known gaps."
10. **CLI facts include a version.** When you record CLI behavior, write the CLI version and the date. The CLI changes often. Wrong: "The CLI ignores `--trust`." Right: "On CLI `2026.10.19-6bbf2c4` (2026-10-26), `--trust` has no effect on rule loading."
11. **One paragraph, bullet or table row is one physical line.** Never hard-wrap. Wrong: one paragraph split over three lines at 80 characters. Right: the whole paragraph on one line.
12. **A manual check has five parts, in order:** action, where to look, expected result, what failure looks like, what the failure means. Wrong: "Run `pnpm probe --dry` and check the output." Right: a table row with the columns Action, Where to look, Expected, Failure and Meaning.
13. **Verify facts before you write them.** Check each statement against the code or a probe. If you cannot check it, label it UNVERIFIED. Wrong: "Cancel stops the turn quickly." Right: "Whether the CLI stops the turn quickly after a cancel is UNVERIFIED."
14. **No sensitive data.** Refer to probe logs by file name only. Never paste API keys, tokens or the content of `~/.cursor/cli-config.json`. Wrong: lines copied from `probe-output/root-scope.jsonl`. Right: "The log is `probe-output/root-scope.jsonl`."
15. **Diagrams.** Use mermaid `flowchart` or `sequenceDiagram` only, and check that mermaid-cli renders them without errors. These pages have no diagrams yet, because this machine does not have mermaid-cli. Wrong: an ASCII drawing or an unchecked mermaid `graph`. Right: a mermaid `sequenceDiagram` that mermaid-cli renders without errors.

## Related

- [AGENTS.md](../AGENTS.md): repo rules and the CLI facts that the design depends on.
- [Architecture](architecture.md): components, chats, prompt flow, the webview, agent root resolution and settings.
- [Cursor CLI over ACP](cursor-acp.md): observed CLI behavior, with evidence and the CLI version.
- [Development](development.md): setup, commands, packaging, the webview preview, tests, manual checks and their costs.
- [Known gaps](known-gaps.md): every known defect, untested feature and risk.
- [Roadmap](roadmap.md): decisions so far, feature status and the planned work.
- [Todo](todo.md): every open task in one list.
- [Claude agent plan](claude-agent.md): proposed support for Claude subscribers through the Claude adapter.
