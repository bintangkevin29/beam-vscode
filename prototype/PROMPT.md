# Task: apply the new chat panel design and logo, and rename Parley to Beam

You are working in the beam repository. Read `AGENTS.md` first and follow all its rules, especially the webview rules. Then restyle Parley's chat panel to match the prototype in `prototype/`, replace the extension's icons with the new logo, and rename the product to Beam (see "Rename to Beam"). Do the redesign first and the rename last, so the rename is one clean sweep.

This is a visual redesign. Keep every existing behavior and message flow. Do not invent features that the extension cannot back with real data.

## Where to look

### The design (read only, do not edit or ship these files)

| File | What it is |
|---|---|
| `prototype/index.html` | The target design. One self-contained HTML file: all CSS is in `<style>`, all behavior is in `<script>`. Open it in a browser to click through it. `prototype/index.html#new` opens the start screen. The fake editor on the left and the window chrome exist only to frame the panel; port only the `<aside class="panel">` part. |
| `prototype/logo.svg` | Full logo: the letter "b" with a sharp four-point sparkle cut out of its bowl. Use at 32 px and larger. |
| `prototype/logo-small.svg` | Same "b" with a bolder sparkle that stays visible at 16–24 px. Use for the activity bar. |
| `prototype/icon.svg` | App icon: the "b" on a dark rounded tile with a teal glow. Use for the Marketplace icon. |

The brand color is `#3CCDCF`. The "b" shape and this color must not change.

The prototype uses `innerHTML` and string templates for speed. Parley must not: the webview rules say React renders all text and there is no `innerHTML`. Port the structure and the CSS, and write the markup as React components.

### The code to change

| File | What to do there |
|---|---|
| `src/webview/app.tsx` | All components: `App`, `Composer`, `MentionList`, `AttachmentChip`, `UserMessage`, `Header`, `Messages`, `Thought`, `PlanCard`, `ToolCard`, `ChangesCard`, `ChangeGroup`. Restyle these to the prototype's layout. |
| `src/webview/chat.css` | The panel's styles. It already uses about 80 `--vscode-*` theme variables. Rewrite it in the prototype's visual language (spacing, radii, cards, chips, menus, pills), but keep colors tied to VS Code theme variables (see "Colors" below). |
| `src/webview/markdown.tsx` | Reply text and code blocks. Match the prototype's `.prose` style (inline code chips, paragraph spacing). Keep Shiki highlighting as it is. |
| `src/webview/state.ts` | The reducer and its `Item` kinds (`user`, `assistant`, `thought`, `tool`, `changes`, `subagent`, `permission`, `plan`, `note`, `error`). Change it only if a new UI piece needs new state. Keep it free of DOM code; it is unit tested in `test/state.test.ts`. |
| `src/protocol.ts` | Messages between the extension and the webview. If a new UI piece needs a new message, add it here first, then to `src/chat.ts`, then to `state.ts` or the listener in `app.tsx` (repo rule). |
| `scripts/webview-preview.mjs` | Serves the built webview in a browser with sample messages. Extend its sample messages so every restyled component appears in the preview. |
| `media/parley-activitybar.svg`, `media/parley-icon.svg`, `media/parley-icon.png` | The current icons. Replace them with the new logo (see "Logo" below). `package.json` references them in `"icon"` and in `contributes.viewsContainers.activitybar`. |

## Map from the prototype to Parley

| Prototype piece (CSS class in `index.html`) | Parley component | Notes |
|---|---|---|
| Panel header `.ph`: agent tabs, new-agent, "All agents", history buttons | `Header` | See "Multiple agents" below; the tabs need backend work. History already exists as the `parley.showHistory` command, a quick pick in `src/chat.ts` and a `view/title` button. A history popover inside the webview would need new protocol messages; keep the quick pick unless you add them properly. |
| Root chip `.root-chip`, bottom left under the input box | `Header` today | Shows `RootInfo` from the `state` message. It moved out of the header to make room for the tabs. |
| User message `.user-msg` / `.user-card`, sticky at the top of its turn | `UserMessage` | Keep the attachment chips. The sticky behavior is pure CSS (`position: sticky` inside a per-turn wrapper), so `Messages` needs to group items into turns. |
| Thought row "Thought for 3s" `.row` + `.thought-body` | `Thought` | Parley does not measure thought duration. Show "Thought" (or "Thinking…" while active) unless you add timing in the webview from first to last `thought` chunk. |
| "Explored 4 files" group `.explore-list` | `ToolCard` | Optional: group consecutive read and search tool calls into one collapsible row. Only do this if `ToolInfo` tells you the kind reliably (see `src/tools.ts`). |
| Edit card `.card.edit` with `+N −N` and inline diff | `ToolCard` for edit tools | The Diff button posts `open-diff`, Revert posts `revert`. The inline diff preview is not available: `AGENTS.md` says the tool call `diff` is not reliable. Keep the card header style and the Diff/Revert actions; do not show an inline diff unless you get it from `src/review.ts`. |
| Shell card `.card.shell` with status pill | `ToolCard` for shell tools | `ToolInfo` has the shell command and output. Map tool status to the pill (running, passed, failed). |
| Subagent card `.card.subs` with one `.sub` row per subagent | the `subagent` item in `Messages` (today a plain `.subagent` row) | See "Subagents" below. |
| Plan card `.card.plan` with "Build" | `PlanCard` | "Build" posts the existing `build-plan` message. |
| Pinned changes bar `.changes` above the composer | `ChangesCard` / `ChangeGroup` | Today the changes card sits in the chat after each turn. The prototype pins the latest turn's changes above the input box. Either is fine; if you pin it, keep the per-turn cards' Revert and Reapply working. |
| Composer `.composer`: chips, textarea, mode pill, model pill, `@` and image buttons, send/stop | `Composer`, `MentionList`, `AttachmentChip` | Mode and model come from `ConfigSelect` options with `configId` `mode` and `model`, set with `set-option`. Do not hardcode the model list. The prototype's "Fast" switch maps to the `[fast=true]` model parameter only if the option list exposes it; otherwise drop the switch. Stop posts `cancel`. |
| Context ring `.ring` | none | Parley has no context usage data. Leave it out. |
| Message footer: copy, retry, restore checkpoint | none yet | Copy is fine to add (webview only). Retry and restore have no backend; leave them out. |
| Start screen `.empty`: logo tile, suggestion cards, quick tips, recent chats | `Messages` when there are no items | Suggestion cards only fill the input box. "Recent" needs a session list message; leave it out or add it through `protocol.ts` properly. Quick tips: see "Shortcuts" below. |
| "Thinking…" with the breathing logo `.think` | the busy state in `Messages` | Shown while `status` is busy and no item of the current turn has arrived yet. |
| Floating "Add to chat · Path" buttons over editor selections | none | That is editor UI, not webview UI. The real features are the `parley.addSelection` command and the new file path command (see "Inline references"). |
| Inline tokens in the input box (`.input-wrap`, `.input-mirror`, `.tok`) | `Composer` | See "Inline references" below. |

## Subagents

Today Parley shows each subagent as one plain row: name, task, state. The prototype shows them as a card. Open `prototype/index.html`, switch to the "Add rate limiting" tab while it runs, or send a message in Agent mode that contains "subagents" or "parallel".

**What the prototype shows**

- Subagents spawned one after another in the same turn, with no other step between them, share one card: "3 subagents · working in parallel", with a pill that counts the running ones and turns into "All done".
- Each row: a spinner or check, a type badge (`Explore`, `General`), the task, the time since it started, and below it the step it is on right now ("Reading src/routes/users.ts"). When it finishes, that line shows its result instead.
- Clicking a row expands its step log (Read, Grep, Edit, Shell, with counts).
- Subagent edits land in the parent turn's changes bar.
- The overview and the tab status use the parent agent's last step ("2 subagents running").

**What the CLI sends** (from `docs/cursor-acp.md`, section "Subagents")

- `subagent_spawned`: `subagentSessionId`, `name` (for example `generalPurpose`), `task`, and `_meta.cursor` with `toolCallId`, `agentId` and `model`.
- `session/update` notifications whose `sessionId` is the `subagentSessionId`: the subagent's own messages and tool calls.
- `subagent_state_update` with `state: "completed"`, then a `tool_call_update` that completes the parent's `Task: <description>` tool call.

**What Parley needs**

1. **Forward the subagent's steps.** `src/chat.ts` (around the `this.subagents.has(sessionId)` check) only uses a subagent's tool calls for edit review and drops the rest. Also send them to the webview, merged with `src/tools.ts` like the parent's tool calls, as a new message such as `{ type: "subagent-step"; id: string; tool: ToolInfo }` (`src/protocol.ts` first). The webview keeps the steps per subagent in `state.ts`; the latest step is the "current step" line.
2. **Result text.** Keep the subagent's last `agent_message_chunk` text as its result. Whether the CLI sends a subagent's message chunks in its session updates is UNVERIFIED; run the full probe once (`pnpm probe "--model=composer-2.5[fast=true]"`) and check the `raw update:` lines in its `subagent` summary before you build on it. Without message chunks, show the completed Task tool call's output, or nothing.
3. **Type badge.** Map `name` to a short label: `generalPurpose` → "General", `explore` → "Explore", and anything unknown → the name as is. Add `model` from `_meta.cursor` to the row's tooltip.
4. **Timer.** The webview stores the spawn time and counts up while running; stop at `subagent_state_update`. States other than `completed` (failed, cancelled) get a red or gray icon; collect the values you see and list them in `docs/cursor-acp.md`.
5. **Hide the parent's Task tool call** when a subagent card shows the same subagent (match `_meta.cursor.toolCallId`), so it does not appear twice.
6. **Grouping.** Group consecutive `subagent` items of one turn into one card. Whether the CLI actually runs several subagents in parallel is UNVERIFIED; the grouping must also look right for a single subagent ("1 subagent", no "in parallel").
7. **Replay.** `session/load` replays `subagent_spawned` and `subagent_state_update` (code reading). A replayed chat shows finished subagent cards; no timers.
8. **Tests.** Reducer tests for `subagent-step`, grouping, and state changes in `test/state.test.ts`, and a sample in `scripts/webview-preview.mjs`.

## Inline references

In the prototype, references sit inside the text at the cursor, not as chips above the input box. Try it: select lines in the fake editor, click in the input box, then press `⌘L` or `⌘⇧L`.

- **No automatic current-file chip.** Do not attach the active editor's file by default.
- **Add selection** (`parley.addSelection`, today `⌘⌥L`) inserts a token like `@auth.ts:10-12` at the cursor position of the input box, not a chip. If the input box does not have focus, use the cursor position it had when it lost focus; if it never had one, append at the end. Add a space before and after the token when needed.
- **`@` file search** inserts `@auth.ts` in place of the typed `@query`, also as a token.
- **Insert file path** is a new command (`beam.insertFilePath` after the rename, title "Insert File Path into Chat"). It inserts the active file's path relative to the agent root as plain text at the cursor, with no attachment and no file content. Reuse the existing `insert` message in `src/protocol.ts`. Add it to the editor context menu and the editor title context menu next to "Add to Chat", and give it a keybinding next to the selection one (for example `cmd+alt+shift+l` / `ctrl+alt+shift+l`; check that nothing in VS Code already uses it).
- **Tokens look like pills but stay plain text.** The prototype keeps a normal `<textarea>` with transparent text and draws the text again in a mirror `<div>` behind it, with each token in a highlighted `<span>`. The mirror must use exactly the same font, size, line height, padding and wrapping as the textarea, and tokens must not change glyph widths (background and `box-shadow` only, no padding, no bold), or the text and the highlight drift apart. Keep the mirror's scroll position in sync with the textarea's. React renders the mirror; no `innerHTML`.
- **Backspace** right after a token deletes the whole token.
- **Data model.** Keep `TextAttachment` and `FileAttachment` as they are in `src/protocol.ts`. The webview keeps a map from token text to its attachment (the `attach` message still delivers the selection text and URI). On send, only attachments whose token is still in the text go to `promptBlocks`. If two selections from the same file have the same range, they share one token. `splitReplayedPrompt` in `src/context.ts` must still turn a replayed message back into text plus references; render the references as tokens in the user message, as the prototype does in `.user-card .tok`. Update `test/context.test.ts` and `test/state.test.ts` for this.
- Chips above the input box stay only for pasted or dropped images and for folders or files added from the Explorer's "Add to Chat", which have no cursor position. Inserting those as tokens too is fine if it feels better; decide and say which.

## Colors

The prototype hardcodes a dark and a light palette. Parley must follow the user's VS Code theme instead:

- Map surfaces, borders, text and muted text to `--vscode-*` variables (`--vscode-sideBar-background`, `--vscode-editorWidget-background`, `--vscode-widget-border`, `--vscode-foreground`, `--vscode-descriptionForeground`, `--vscode-input-background`, and so on). `chat.css` already does this; keep that approach.
- Use the brand color as the accent: define `--beam-accent: #3ccdcf` and use it where the prototype uses `--accent` (selected mode pill, focus ring, primary buttons, check marks, spinners, active states).
- In light themes, `#3ccdcf` is too light for text on white. The prototype uses `#0b9ea1` for accent text in light mode. Use `body.vscode-light` (VS Code sets this class on the webview body) to switch the accent text color. Keep `#3ccdcf` for fills and the logo.
- Text on an accent fill: dark (`#042a2b`) in dark themes, white in light themes.
- The mode pills: Agent uses the accent, Plan uses amber, Ask uses blue (see `.mode-pick[data-mode=...]` in the prototype).

Check the result in at least one dark, one light and one high-contrast VS Code theme.

## Logo

1. **Activity bar.** Replace `media/parley-activitybar.svg` with the shape from `prototype/logo-small.svg`. VS Code renders activity bar icons as a single-color mask, so the fill color does not matter, but the file must be one path with `fill-rule="evenodd"` (as it is) so the sparkle stays a hole.
2. **Marketplace icon.** `package.json` `"icon"` must be a PNG. Export `prototype/icon.svg` to `media/parley-icon.png` at 256×256 (for example with headless Chrome or `rsvg-convert` if installed), and copy `icon.svg` to `media/parley-icon.svg`.
3. **Inside the webview.** Put the logo in the start screen tile and the "Thinking…" indicator. Render it as an inline React SVG component (the path data is in `prototype/index.html`: `B_LETTER`, `STAR_SHARP`, `STAR_BOLD`, and the `logo()` helper). Use the bold sparkle below 32 px. An inline SVG needs no CSP change; an `<img>` would need the file under the webview's `localResourceRoots`.
4. The product is renamed to Beam. See "Rename to Beam" below.

## Shortcuts and quick tips

The prototype's quick tips list shortcuts that do not all exist in Parley. The start screen must show only shortcuts that work.

- "Add selected code" is `⌘⌥L` (`ctrl+alt+l` on Windows and Linux), from `contributes.keybindings` in `package.json`. The prototype shows `⌘L`; in VS Code `⌘L` already selects the current line, so do not take it. Show the real keybinding, and show `ctrl+alt+l` on non-Mac platforms.
- "Insert file path" is the new command from "Inline references". The prototype shows `⌘⇧L`; in VS Code that selects all occurrences of the current word. Show the keybinding you actually contribute.
- `@` (mention a file), `⇧⏎` (new line), `⏎` (send) and pasting an image already work in `Composer`.
- `⌘.` (switch mode), `⌘/` (pick model), `Esc` (close menus) and stop can be added inside the webview's key handler; they only work while the panel has focus. Add them only if you implement them.
- `⌘N` belongs to VS Code (new file). Do not list it.
- `⌃1–9` (switch agent tab): see "Multiple agents".

## Multiple agents (tabs)

The user often runs several agents on one workspace at the same time. Picking a chat from history to switch is too slow, and it stops the current chat. The prototype solves this with agent tabs. Open `prototype/index.html`: it starts with three agents, one finished, one working in the background, and one waiting for a delete approval.

**What the prototype shows**

- **Tabs** in the header (`.agent-tabs`, `.atab`), one per open chat. Each tab shows a status: a spinner while working, a pulsing amber dot while waiting for approval, a teal dot when it finished in the background and the user has not looked yet, nothing when idle. Tabs shrink to share the width. Close with the `×` or a middle click; a closed chat stays in history. `+` opens a new agent tab.
- **"All agents" overview** (`#agentsMenu`): every open agent with its status, last step ("Running bun test --changed", "Wants to delete auth-v1.ts"), changed lines, and its `⌃1–9` shortcut.
- **Attention badge** on the overview button and the activity bar icon: the number of agents in other tabs that wait for approval or finished unseen.
- **Alerts**: when a background agent finishes or needs approval, a toast says so with a "View" button that switches to it.
- **Status bar**: "2 agents working · 1 waiting for approval".
- **History** marks chats that are already open in a tab, and opening one of those switches to its tab instead of loading it again.
- Each tab keeps its own thread, scroll position, draft text, attachments, mode, model, changes bar and context.

**What Parley needs for this (backend)**

Today `ChatController` in `src/chat.ts` has exactly one session (`session`, `sessionId`, `lostSessionId`), and `loadSession` replaces it. Tabs need:

1. **One controller state per chat.** Split the per-session state out of `ChatController` into a per-chat object: session ID, status, mode and model options, `TurnReview` and snapshot, pending permission requests, replay flag, lost-session recovery. `ChatController` keeps a map of open chats and the active chat ID.
2. **A chat ID on every message.** Every `ToWebview` message that belongs to a chat (`user`, `chunk`, `thought`, `tool`, `changes`, `permission`, `plan`, `turn-end`, `error`, `state`, ...) gets a `chatId`. Every `FromWebview` message that acts on a chat (`prompt`, `cancel`, `permission`, `set-option`, `open-diff`, `revert`, `build-plan`, ...) sends one. Add new messages for `open-chat`, `close-chat`, `switch-chat` and a `chats` list (ID, title, status, last step, changed lines). Follow the repo rule: `src/protocol.ts` first, then `src/chat.ts`, then the webview.
3. **Webview state per chat.** `src/webview/state.ts` becomes a map of chat ID to the current `ChatState` plus the active ID. Messages for background chats still go into their state, so switching is instant. Add reducer tests in `test/state.test.ts` for routing by `chatId`, unread marking and closing.
4. **Agent processes.** `AGENTS.md` says the model is one value for the whole agent process. If tabs may use different models, each chat needs its own `agent acp` process. If they share one process, the model picker must apply to all tabs and say so. Decide, and write down which one you chose. Check whether one process accepts several concurrent `session/prompt` calls before you rely on it (run a probe; `AGENTS.md` has the rules for probes).
5. **Edit review with parallel agents.** Two agents can edit the same working tree at the same time. The snapshot at the start of a turn then contains the other agent's half-done edits, and a revert can undo the other agent's work. At minimum, show a warning on the changes card when another agent changed the same file during the turn. Write this down in `docs/known-gaps.md`.
6. **VS Code integration.** Set `WebviewView.badge` to the attention count (the activity bar badge in the prototype). When the panel is hidden and an agent finishes or asks for permission, show `vscode.window.showInformationMessage` with a "View" action that reveals the panel and switches to that tab.
7. **Limits.** Cap open tabs (for example 8) and say so when the cap is hit. Closing a working tab cancels its turn first.

**Shortcuts:** `⌃1`–`⌃9` switch tabs in the prototype, and they only work while the webview has focus. Check that they do not clash with VS Code keybindings before you keep them; otherwise contribute commands (`beam.nextAgent`, `beam.previousAgent`) and let the user bind keys.

## Rename to Beam

The product name changes from Parley to Beam. The extension is not published (version `0.0.1`), so no migration for existing users is needed.

- **Display name and package:** in `package.json`, set `"displayName": "Beam"` and `"name": "beam"`, and rewrite the `description` if it says "Parley". Ask the user before you change `publisher`; `publisher.name` becomes the Marketplace ID and cannot change after publishing.
- **IDs:** rename every `parley.*` ID to `beam.*`: commands (`beam.openChat`, `beam.addSelection`, ...), the view container `beam`, the view `beam.chat`, settings (`beam.agentRoot`, `beam.agentPath`, `beam.model`), command categories ("Beam"), menu `when` clauses (`view == beam.chat`) and keybindings. Update every `registerCommand`, `getConfiguration("parley")` and view ID in `src/`.
- **Internal names:** the `parley-before` diff scheme becomes `beam-before`, temp folder prefixes `parley-*` become `beam-*`, and CSS variables `--parley-*` become `--beam-*`.
- **Files:** rename `media/parley-activitybar.svg` and `media/parley-icon.{svg,png}` to `media/beam-*`, and update `package.json`. The `vsce package` output becomes `beam-<version>.vsix`.
- **Text:** user-facing strings in `src/chat.ts`, `src/extension.ts` and the webview (titles, errors, empty state, quick pick titles), `README`, `docs/` and `AGENTS.md` (title, layout, rules, testing notes).
- **Tests:** `test/*.test.ts`, `test/integration.cjs` and `scripts/integration.mjs` use the old IDs and settings (for example `parley.agentPath` in the crash recovery step). Update them.
- **Check:** `rg -i parley` across the repo (excluding `node_modules`, `dist` and `prototype/`) must return nothing. Then run `pnpm typecheck`, `pnpm test` and the integration test once.
- Do not edit the test monorepo, and do not touch the user's Cursor CLI config.

## Rules that matter most here

- No `innerHTML`, no raw HTML from the agent, file links without `href` (use `FileLink`).
- The webview bundle is an ES module with code splitting; do not break the CSP in `ChatController.html`.
- Messages render once per animation frame; keep the batching in `app.tsx`.
- Match the existing code style: 2-space indent, double quotes, semicolons, comments only for constraints the code cannot show.
- Do not touch `prototype/`. Do not commit it unless the user asks.

## How to check your work

1. `pnpm typecheck` and `pnpm test` (outside the sandbox; see `AGENTS.md`).
2. `pnpm preview:webview`, then open http://127.0.0.1:4777/ next to `prototype/index.html` and compare them component by component: empty chat, a running turn, a finished turn with thought, tools, edits, shell output and a changes card, a plan card, a permission prompt, an error.
3. Try it in VS Code by hand: `code --extensionDevelopmentPath="$PWD" ../monorepo/apps/web`. Check the activity bar icon, a dark, a light and a high-contrast theme, a narrow and a wide panel, and the `⌘⌥L` selection flow.
4. Run `pnpm test:integration` once at the end, not in a loop (it sends one real prompt).

## When you are done

Report what changed per component, which prototype pieces you left out and why, any new protocol messages, and before/after screenshots from the preview. Update `docs/` and `AGENTS.md` where they describe the UI or the icons.
