<p align="center">
  <img src="media/beam-icon.svg" alt="beam logo" width="96" height="96" />
</p>

<h1 align="center">beam</h1>

<p align="center">
  <strong>A VS Code chat UI for the Cursor agent — monorepo-aware, multi-tab, and built on ACP.</strong>
</p>

<p align="center">
  <a href="#features">Features</a> •
  <a href="#prism-code-review">Prism</a> •
  <a href="#installation">Installation</a> •
  <a href="#shortcuts">Shortcuts</a> •
  <a href="#settings">Settings</a> •
  <a href="#development">Development</a>
</p>

---

**beam** is for developers who want to stay in Visual Studio Code and get the most out of their AI coding subscription — without switching editors. It currently supports **Cursor** via the [Cursor CLI](https://cursor.com) (`agent acp`) over the [Agent Client Protocol (ACP)](https://agentclientprotocol.com).

Its core idea is the **agent root**: open a single app folder in VS Code while the agent runs from the full repository or monorepo root — so it reads your top-level `AGENTS.md`, `.cursor/rules`, `.cursor/mcp.json`, and sibling packages without forcing you to open the entire monorepo.

## Features

### Monorepo-First Agent Root
- Automatically detects your repository root from `nx.json`, `pnpm-workspace.yaml`, `turbo.json`, `lerna.json`, `rush.json`, `package.json` workspaces, or `.git`.
- Override per workspace with `beam.agentRoot` or switch on the fly from the root picker in the panel.
- File links, `@` mentions, and edit diffs resolve relative to the agent root.

### Up to 8 Parallel Agents
- Run up to **8 independent chats** in editor tabs — each backed by its own `agent acp` child process with its own **model**, **effort level**, **mode** (`Agent`, `Plan`, `Ask`), and transcript.
- **Git worktree isolation**: when two Agent-mode chats edit the same repository at the same time, beam offers to spin up an isolated worktree under `.beamworktree/`.
- Activity bar **Home** view with open chats, searchable chat history grouped by day, unread badges, notifications, and a status bar indicator.

### Live Turn Control
- **Steer, Interrupt, or Queue** messages while a turn is running — without waiting for the agent to finish.
- **Streaming thread UI** with collapsible thoughts, grouped explored files, live background shell output, parallel **subagent cards** (timers, step logs, results), and a live to-do bar.
- **Plan mode cards** with one-click **Build**, **Build with subagent** (pick a Task model), or **Reject**.

### Rich Context & Inline References
- Type `@` for fuzzy file/folder search across the entire agent root, rendered as inline tokens (`@auth.ts:10-12`).
- Attach editor selections, VS Code **Problems**, **Terminal output** (via shell integration), **Git diff**, pasted images, drag-and-drop files, or quoted selections straight from the chat thread (`Cmd/Ctrl+L`).
- `/` slash commands & pinned skills, **Multitask** toggle, and a **context window ring** showing token usage broken down by system prompt, tools, rules, skills, MCP, subagents, and conversation.

### Turn-Based Edit Review
- Takes a non-destructive git snapshot (isolated temp index and object store — never touches your repo's staging area) before each turn.
- Open any edit in VS Code's native diff editor, **Revert** or **Reapply** individual files or whole turns, spot changes made by shell commands or outside edits, and get overlap warnings when parallel chats touch the same file.
- **Apply** button on Markdown code blocks asks the agent to merge the snippet into its file.

### Theme-Native Panel
- Adapts to your VS Code color theme (dark, light, and high contrast) and file icon theme.
- **Shiki** syntax highlighting in your active editor theme, word-level inline diff views, and rendered **Mermaid** diagrams & **SVG** previews.
- Customizable accent color (`beam.accentColor`), optional `Co-authored-by` commit trailer suppression (`beam.coauthor.commits`), and built-in **Settings** screen.

## Prism Code Review

**Prism** is beam's built-in, two-pass read-only code reviewer (adapted from [`laude-institute/rev-engine`](https://github.com/laude-institute/rev-engine)):

1. **Review** — a fresh read-only (`Ask` mode) session inspects the diff and surrounding codebase for defects, missing tests, docs drift, and maintainability issues.
2. **Verify & Rank** — a second fresh session checks each finding against the code, drops false positives and duplicates, and ranks confirmed findings by severity and confidence.

Review **uncommitted changes**, **branch comparisons** (`merge-base(base, head)..head`), or **GitLab merge requests** (read-only `read_api` personal access token stored in VS Code `SecretStorage`, checked out in a temporary worktree that is cleaned up automatically). Launch Prism from the activity bar Home view, the Command Palette (`beam: Open Prism`), the changes bar, or `/prism` in chat.

## Requirements

- **VS Code** `^1.100.0`
- **Cursor CLI** (`agent` binary, version `2026.10.19` or newer) with an active login (`agent login`) or a Cursor API key stored via `beam: Set Cursor API Key`
- **Git** (used for edit snapshots, `@` file listing, worktrees, and Prism reviews)

> On Windows, if PowerShell is restricted, beam can install and run the Cursor CLI directly using VS Code's bundled Node runtime without PowerShell.

## Installation

### Build and install from source

Requires **Node.js 20+** and **pnpm 11** (`corepack enable`).

```bash
git clone https://github.com/bintangkevin29/beam-vscode.git
cd beam-vscode
pnpm install
pnpm package
code --install-extension beam-*.vsix
```

Or run directly in an Extension Development Host:

```bash
pnpm build
code --extensionDevelopmentPath="$PWD" /path/to/your/workspace
```

### Authentication

beam uses your saved Cursor CLI login (`agent login`) by default. To use an API key instead without touching your saved CLI login, run **beam: Set Cursor API Key** from the Command Palette — the key is stored in VS Code `SecretStorage` and passed via environment variable only.

## Shortcuts

| Shortcut (macOS) | Shortcut (Windows / Linux) | Action |
| --- | --- | --- |
| `Cmd+Alt+L` | `Ctrl+Alt+L` | Add editor selection or terminal output to chat |
| `Cmd+Alt+Shift+P` | `Ctrl+Alt+Shift+P` | Insert file path into chat |
| `Cmd+L` *(in thread)* | `Ctrl+L` *(in thread)* | Quote selected thread text into chat |
| `Cmd+.` *(in panel)* | `Ctrl+.` *(in panel)* | Switch mode (`Agent` / `Plan` / `Ask`) |
| `Cmd+/` *(in panel)* | `Ctrl+/` *(in panel)* | Open model & effort picker |
| `Cmd+N` / `Cmd+R` / `Cmd+W` *(in panel)* | `Ctrl+N` / `Ctrl+R` / `Ctrl+W` *(in panel)* | New chat / Reset chat / Close tab |

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `beam.agentRoot` | `""` | Folder the agent runs from. Empty auto-detects the monorepo or git root. |
| `beam.agentPath` | `"agent"` | Path to the Cursor CLI binary. |
| `beam.model` | `""` | Default model for new chats in workspaces with no remembered model. |
| `beam.coauthor.commits` | `false` | Allow Cursor's `Co-authored-by` git commit trailer (`false` strips it). |
| `beam.accentColor` | `""` | Custom panel & logo accent color as `#rrggbb` (default `#3ccdcf`). |
| `beam.doodle` | `true` | Show the wandering doodle companion above the input box. |
| `beam.whip` | `true` | Show the whip nudge handle next to the input box on wide panels. |

## Development

```bash
pnpm install           # Install dependencies
pnpm build             # Bundle extension + webview into dist/
pnpm watch             # Watch build (unminified, React dev mode)
pnpm typecheck         # TypeScript check (tsc --noEmit)
pnpm test              # Run unit & controller tests (fake CLI, no network)
pnpm preview:webview   # Preview the React webview in a browser at http://127.0.0.1:4777/
pnpm package           # Build a distributable .vsix
```

For architecture notes, ACP protocol behavior, and known limitations, start at [`docs/index.md`](docs/index.md) and [`docs/known-gaps.md`](docs/known-gaps.md).

## Third-Party Notices

- Prism's reviewer and verifier prompts (`src/review-prompts.ts`) are adapted from [`laude-institute/rev-engine`](https://github.com/laude-institute/rev-engine), licensed under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).

## License

MIT — see [`LICENSE`](LICENSE) for details.
