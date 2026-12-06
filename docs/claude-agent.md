# Claude agent plan

This page is a plan to let a person with a Claude subscription (Pro or Max) use beam. A person with a Cursor subscription keeps using beam as before. In this plan, beam starts Claude Code through the Claude adapter, an ACP agent from npm, in place of the CLI. Nothing on this page is built. The facts about the Claude adapter come from code reading of `@agentclientprotocol/claude-agent-acp` version `0.99.1` (published 2026-10-30) on 2026-11-01. No probe has run against it. The user asked for the plan on 2026-11-01, and every decision on this page is proposed until the user confirms it.

## Goal

A Claude subscriber installs Claude Code and runs `claude /login` once. Then the subscriber picks Claude in beam's settings. The panel has the same parts as for Cursor: agent tabs, history, edit review, attachments, plan cards, subagent cards and the context ring. A Cursor subscriber sees no change. In a Claude chat, beam hides the features that only the CLI offers and does not imitate them.

## Subscription terms

This is an open decision for the user, and the user must make it before anyone writes code. Anthropic's Agent SDK documentation (read on 2026-11-01) says that third-party developers may not offer claude.ai login or its rate limits in their products without Anthropic's approval. In this plan each person uses their own Claude Code login on their own machine. Whether that use is allowed is UNVERIFIED. The Claude adapter allows a subscription login by default. Its flag `--hide-claude-auth` refuses every session and turn that a subscription pays for. The alternative is an Anthropic API key (`ANTHROPIC_API_KEY`). Anthropic bills a key per token, not through the subscription.

## Agent kind

A new setting `beam.agentKind` with the values `cursor` (default) and `claude` selects the agent kind. A change restarts beam, like a change of `beam.agentPath`. The first version uses one agent kind for all chats of a window. Each chat already has its own agent process, so a mix of Cursor and Claude agent tabs in one window is possible later. A mix doubles the number of test cases, so the plan leaves it out until the user asks for it.

## Claude adapter runtime

The Claude adapter has two parts: its JavaScript, and the native Claude Code binary that it starts through the Claude Agent SDK.

| Part | Plan | Reason |
| --- | --- | --- |
| Adapter JavaScript | esbuild bundles it into `dist/claude-agent.js`. beam starts it with the editor's Node (`process.execPath`, `ELECTRON_RUN_AS_NODE=1`), as `cliCall` in `src/acp/agent.ts` already does for a `.js` agent path. | No `npx` at run time, so no network and no change of the adapter version. The adapter is ESM, and esbuild already bundles the ESM ACP SDK. |
| Claude Code binary | beam does not ship it. beam sets `CLAUDE_CODE_EXECUTABLE` to the user's own `claude` (found on `PATH`, or in a new setting `beam.claudePath`). | The SDK's binary for one platform (`@anthropic-ai/claude-agent-sdk-darwin-arm64` `0.3.312`) is about 276 MB unpacked. A Claude subscriber already has Claude Code installed. |
| Version check | beam reads `claude --version` before each start, like `readCliVersion` and `isCliTooOld` in `src/acp/agent.ts` do for the CLI. beam refuses a version older than the one that the probe checked. | The adapter `0.99.1` uses Agent SDK `0.3.312`. On 2026-11-01 this machine had Claude Code `2.1.316`. Whether the adapter works with a different installed Claude Code is UNVERIFIED. |

## Sign-in

The Claude adapter uses the login of the installed Claude Code. It sends the account kind to the client in the notification `_auth/status_update`, and the kind `none` means logged out. beam declares `clientCapabilities.auth.terminal: true` in `initialize`. Then the `initialize` response lists two terminal login methods: `claude-ai-login` (subscription) and `console-login` (API billing). Each method has the arguments for the adapter's own login command. In a remote environment (`NO_BROWSER`, `SSH_CONNECTION`, `SSH_CLIENT`, `SSH_TTY` or `CLAUDE_CODE_REMOTE` set), the adapter lists one method `claude-login` instead. With `--hide-claude-auth`, the adapter lists no subscription method. beam shows a sign-in button when the kind is `none`, and the button runs the chosen method's command in a VS Code terminal. An optional command "beam: Set Anthropic API Key" stores a key in `SecretStorage` and passes it as `ANTHROPIC_API_KEY`, never as an argument. The command "beam: Set Cursor API Key" stays Cursor-only.

## Feature mapping

Each row is one place where beam depends on the CLI today. The Cursor column is CLI `2026.10.22-27dcf5f` (2026-10-26), unless the Cursor CLI over ACP page says otherwise. The Claude column is code reading of the Claude adapter `0.99.1`. "Same" means that the existing code works without a change, and each "Same" is UNVERIFIED until the probe in step 2 runs.

| Feature | Cursor today | Claude adapter `0.99.1` | Work |
| --- | --- | --- | --- |
| Modes | `agent`, `plan`, `ask` | `default`, `acceptEdits`, `plan`, `auto`, `bypassPermissions` (`bypassPermissions` only when the process does not run as root and the settings do not disable it) | The mode picker reads the list, so it shows them. Five places use the Cursor IDs: Build and Apply switch to `agent` (`src/chat.ts`), `templateOptions` and `blockingChat` (`src/chats.ts`), the Prism check for `ask` (`src/review-flow.ts`) and `FALLBACK_OPTIONS` (`src/model-memory.ts`). Each place gets a mode ID per agent kind: Apply uses `acceptEdits`, and Prism uses `plan` because it is read-only. Build sets its mode through the plan answer (row "Plan card"). |
| Model and effort | `model` option, effort found by category `thought_level` | `model` option, `effort` option with category `thought_level` | Same through `modelControls`. |
| Effort flyout of other models | `cursor/list_available_models` | No such request | The model menu shows a flat list without a flyout, as with `noflyout=1` in the preview. |
| Plan card | Blocking request `cursor/create_plan` | The `ExitPlanMode` tool call asks through `session/request_permission`. The options include `exit-plan-auto` (when auto mode is offered), `exit-plan-accept-edits` (only when auto mode and bypass are not offered), `exit-plan-default` and a reject option. Each allow option also sets the mode after the plan. | New code in `src/chat.ts` shows that permission request as the plan card. With the default mode list, `auto` is offered, so `exit-plan-accept-edits` is missing. Build sends `exit-plan-auto` then, and `exit-plan-accept-edits` when it is listed. Which option Build sends is a decision for the user. Reject sends the reject option. |
| "Build with subagent" model menu | Legacy IDs from `agent --list-models` and `executorSlug` | No such list | Hide the menu in Claude chats. Whether the Agent tool takes a model name is UNVERIFIED. |
| Subagent cards | `subagent_spawned`, `subagent_state_update`, enabled by `clientCapabilities._meta.subagents: true` | The ACP subagents RFD (an ACP draft proposal): `subagent_update` and `session_message`, enabled by `clientCapabilities.subagents: {}` (an object, not `true`) | A second mapping in `src/acp/agent.ts` that produces the same webview messages. |
| Steer | beam cancels the turn and sends again (`steerWhenReady`) | Real steering: the `_session/steering` request, advertised in `initialize` `_meta.steering` | Use the real request in Claude chats. Interrupt and Queue stay as they are. |
| To-do list | `cursor/update_todos` and the ACP `plan` update | ACP `plan` update | Same through `planTodos`. |
| Context ring | beam reads the CLI's `store.db` (`src/usage.ts`) | ACP `usage_update` with `used`, `size` and `cost` | The ring shows the total only. The popover has no categories in Claude chats. |
| History | `session/list`, `session/load` | `session/list`, `session/load` (`loadSession: true`) | Same. The replay format is UNVERIFIED. |
| Questions | `cursor/ask_question` (never sent) and beam's `ask_user` MCP tool | ACP elicitation requests (a form that the agent asks the client to show) and beam's `ask_user` MCP tool | `ask_user` works for both. Elicitation is a later step. |
| Edit review | Snapshot plus edit tool calls | Same snapshot; edit tool calls in the adapter's own message format | Check that `TurnReview.track` finds the path. |
| Permission prompts | Only deletes, with the user's `unrestricted` config | Edits and shell commands in `default` mode | No code change. The user sees more permission prompts, or picks `acceptEdits`. |
| Rules files | `AGENTS.md`, `.cursor/rules`, read from the process folder | `CLAUDE.md`, `.claude/` | No code change planned. Whether Claude Code reads `CLAUDE.md` from the process folder or the session folder is UNVERIFIED. |
| MCP approval | `src/mcp-approval.ts` | Claude Code has its own approval for project `.mcp.json` servers | Skip beam's check in Claude chats. Whether the Claude adapter loads unapproved project MCP servers is UNVERIFIED. |
| CLI install, version check | `src/cli-install.ts`, `readCliVersion`, `isCliTooOld` | `claude --version` | Skip the install offer; add the Claude Code version check. |
| Orphan reaper | `reapOrphans` matches a command line that ends in ` acp` | The command line contains `claude-agent.js`, and it ends in `--hide-claude-auth` when beam passes that flag | `reapOrphans` also matches a command line that contains `claude-agent.js`. |
| Commit trailer | `GIT_CONFIG_*` entries drop Cursor's trailer | UNVERIFIED: Claude Code adds a `Co-Authored-By` line to the commit message by default. No run of Claude Code `2.1.316` checked it. | The git config affects only `--trailer` input, so it does not remove a line in the message text. Claude Code's own attribution setting (`includeCoAuthoredBy` or `attribution`) is the likely fix; UNVERIFIED. |

## Code shape

- A pure module `src/agent-kind.ts` (no `vscode` import, with a test) holds one record per agent kind. The record has the start command, the environment, the mode IDs for Apply and for a read-only review, and flags such as `hasModelCatalog`, `hasSessionStore` and `hasRealSteering`. Callers read the flags, and no caller tests the kind by name.
- `AgentOptions` gets `kind`. `AgentProcess` sends the matching client capabilities in `initialize` and maps both subagent formats to the same events.
- `test/fake-agent.mjs` gets a `--kind claude` switch. With it, the fake agent sends the Claude adapter's message formats: the modes, the `ExitPlanMode` permission request, RFD subagents and `usage_update`. The controller tests then run against both agent kinds.
- A preview scenario `claude` shows a Claude chat: the mode list, the ring without categories, and the plan card from a permission request.

## Steps

| Step | Work | Done when |
| --- | --- | --- |
| 1 | The user decides on the subscription terms. | The decision is written in the Roadmap page. |
| 2 | A probe `pnpm probe --only=claude` starts the Claude adapter in a temp folder. It sends one prompt in each mode, plus one plan, one subagent and one steer, and logs every message. It sends real prompts and uses the user's Claude usage. It runs with `CLAUDE_CONFIG_DIR` set to an empty temp folder, so its sessions and settings stay out of the user's Claude Code config. The probe deletes the folder afterwards. Whether that folder then needs its own `claude /login` is UNVERIFIED. | The log shows the message formats in the feature mapping table. The author corrects every row that differs before step 3 starts. |
| 3 | `src/agent-kind.ts`, the setting, the bundle of the adapter, the start through `CLAUDE_CODE_EXECUTABLE`, sign-in and the version check. | A Claude chat answers one prompt in the integration test. |
| 4 | Modes, plan card, subagent mapping, real steering and the ring total. | The controller tests pass against the fake agent in both agent kinds. |
| 5 | The `claude` preview scenario and the manual checks in VS Code. | The checks of the Development page pass for one Claude chat. |

The estimate is two to three weeks of work for one person, mostly in steps 4 and 5. This estimate is a guess, not a measurement.

## Open questions

| Question | Status |
| --- | --- |
| May beam use a person's Claude subscription login? | Open, for the user |
| Which plan answer does Build send in a Claude chat: `exit-plan-auto` or `exit-plan-accept-edits`? | Open, for the user |
| Does the Claude adapter `0.99.1` work with the user's installed Claude Code? | UNVERIFIED |
| Does the `ExitPlanMode` permission request contain the plan text that the plan card needs? | Code reading: the text is in `input.plan`, or in a file named by `rawInput.planFilePath`. UNVERIFIED in a real run. |
| Does the Claude adapter's `session/list` show sessions that the interactive `claude` created in the same folder? | UNVERIFIED |
| Does Claude Code's attribution setting remove its `Co-Authored-By` line in a run through the Claude adapter? | UNVERIFIED |
| How much memory does one agent process of the Claude adapter use with its Claude Code child, times 8 agent tabs? | UNVERIFIED |

## Related

- [Roadmap](roadmap.md): the decision row for this plan and the other planned work.
- [Claude Agent SDK overview](https://platform.claude.com/docs/en/agent-sdk/overview): Anthropic's documentation, with the terms on claude.ai login in third-party products.
- [Cursor CLI over ACP](cursor-acp.md): the CLI behavior that the feature mapping compares against.
- [Architecture](architecture.md): the components that the plan changes.
- [Known gaps](known-gaps.md): every known defect, to read before the work on Claude support starts.
- [Documentation index](index.md): glossary and editing rules.
