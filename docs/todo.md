# Todo

This page lists all open work on beam in one place. Each row names its source page, where the reason and the evidence are. Add a new todo here first. When a todo is done, remove its row here and update the Roadmap and Known gaps pages. A row has an ID, so that a message or a commit can refer to it.

## Open

| ID | Todo | Area | Detail |
| --- | --- | --- | --- |
| T2 | Manual checks in VS Code | Release | Tabs, inline references, effort and Fast, subagent cards, themes, a narrow panel, the shortcuts, Apply, text attachments and API key entry with a valid key. Run the integration test once. See [Roadmap](roadmap.md) and [Development](development.md). |
| T3 | Distribution and release | Release | Open-source under MIT. Share a `.vsix` from `pnpm package`, or publish to VS Code Marketplace / Open VSX once a publisher and `repository` URL are set. Optional: `CHANGELOG.md` and CI. |
| T5 | Unit tests for `src/theme.ts`, `src/terminals.ts` and the React components | Testing | The pure modules and the controller have tests. These have none. |
| T8 | Get questions from the agent | Protocol | The CLI never sends `cursor/ask_question` (CLI `2026.10.22-27dcf5f`: not in Agent, Ask or Plan mode, with three models, and no client flag turns the tool on; see "Questions" in [Cursor ACP](cursor-acp.md)). Built instead: beam's own `ask_user` MCP tool. Each session of a chat gets it through `mcpServers` of `session/new` and `session/load`, served over loopback HTTP by the extension host (`src/ask-server.ts`). The tool returns at once and tells the agent to end its turn; the question card outlives the turn, and the user's click is sent as the next message. It is tested against the fake CLI only, and has not run against the real CLI. Next: run the `ask-tool` probe scenario (one real prompt), which shows whether the model calls the tool and what the permission request of an MCP call contains; then decide on an auto-allow for it. The card has no free-text answer: the user can type a message instead. |
## After v1

| ID | Todo | Area | Detail |
| --- | --- | --- | --- |
| T20 | Debug preset | Modes | Agent mode plus instructions for a loop of temporary logging. Later: a local server that collects the logs. |
| T21 | Multitask: chats in git worktrees | Modes | The toggle is built (step 1). Step 2: beam starts several chats itself, each in its own git worktree. See the "Modes" section of [Roadmap](roadmap.md). |
| T23 | MCP server settings and switching Cursor teams | Other | |

## Blocked

| ID | Todo | Blocked by |
| --- | --- | --- |
| T30 | Rename and delete chats | The CLI offers no ACP method for either. |
| T31 | The terminal's selection as a chip | VS Code 1.100 has no stable API to read it. |

## Related

- [Roadmap](roadmap.md): decisions, feature status and the recommended order of work.
- [Known gaps](known-gaps.md): every known defect, untested feature and risk.
- [Development](development.md): commands, manual checks and the webview preview.
- [Documentation index](index.md): glossary and editing rules.
