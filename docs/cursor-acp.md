# Cursor CLI over ACP

This page records what the Cursor CLI does when a client talks to it over ACP. Unless a line says otherwise, the facts come from CLI version `2026.10.19-6bbf2c4`, observed on 2026-10-26. Later on 2026-10-26 the CLI updated itself to `2026.10.22-27dcf5f`, and the full probe ran once on it, with an empty temp `CURSOR_CONFIG_DIR`. The sections "Subagents" and "Several sessions in one process" use that run. Cursor's official contract is the ACP page of the CLI docs, linked in Related. Several facts below are not in that contract, so a CLI update can change them.

## Sources

| Source | What it gives | Label on this page |
| --- | --- | --- |
| Probes: `scripts/probe.mts` and `scripts/rules-probe.mts`, plus single `initialize` and `session/new` calls | Behavior seen in real runs | verified |
| The CLI's bundled JavaScript in `~/.local/share/cursor-agent/versions/<version>/`; the ACP layer is in `9152.index.js` | Internal logic that no run exercised | code reading |
| Cursor's ACP docs page | The documented contract | documented |
| Not checked by any of the above | | UNVERIFIED |

## Startup and capabilities

The client starts `agent [global flags] acp` and talks over stdin and stdout. `agent --help` does not list the `acp` command, but Cursor's docs describe it (documented). Global flags such as `--api-key`, `--add-dir`, `--workspace` and `--trust` must come before `acp`.

The `initialize` response (verified):

| Field | Value |
| --- | --- |
| `protocolVersion` | `1` |
| `agentCapabilities.loadSession` | `true` |
| `agentCapabilities.mcpCapabilities` | `http: true`, `sse: true` |
| `agentCapabilities.promptCapabilities` | `image: true`, `audio: false`, `embeddedContext: false` |
| `agentCapabilities.sessionCapabilities` | `list`, `subagents` |
| `authMethods` | one entry, `cursor_login` |

`embeddedContext: false` means that a client must not send embedded resources. "Prompt content" describes what the CLI does with each content block.

The `initialize` response has no `agentInfo`, so it does not report the CLI version (verified on CLI `2026.10.22-27dcf5f` on 2026-10-26). `agent --version` prints the version as `<year>.<month>.<day>-<commit>`, for example `2026.10.22-27dcf5f`, in about 0.3 seconds. beam's version check uses that command. In one run in a temp git folder on the same version, `initialize` answered after 0.65 seconds and `session/new` after 6.1 seconds, counted from the process start. The full integration test also passed on that version on 2026-10-26.

Two `clientCapabilities._meta` flags are not in Cursor's docs. `subagents: true` turns on subagent updates ("Subagents"). `parameterizedModelPicker: true` selects the parameterized model picker, where the selected model adds options such as the effort level ("Model picker modes").

Team-level MCP servers from the Cursor dashboard do not work in ACP mode (documented).

## Authentication

| Method | How | Status |
| --- | --- | --- |
| Saved CLI login | Run `agent login` once. The agent process uses the saved login. | verified |
| ACP `authenticate` with `methodId: "cursor_login"` | Without a saved login, the CLI opens a browser login and saves the token. | code reading; beam's sign-in button is UNVERIFIED |
| API key | `CURSOR_API_KEY` environment variable or `--api-key` | documented. A fake key changed the error, so the CLI reads it. A valid key is UNVERIFIED. |
| Auth token | `CURSOR_AUTH_TOKEN` environment variable or `--auth-token` | documented; UNVERIFIED |

Cursor's docs show `authenticate` before `session/new`. With a saved login, `session/new` works without `authenticate` (verified). The table shows how `session/new` reacts to the login and the key. All rows are verified on CLI `2026.10.19-6bbf2c4` on 2026-10-26, except the last row.

| Saved login | `CURSOR_API_KEY` | `AGENT_CLI_CREDENTIAL_STORE` | `session/new` |
| --- | --- | --- | --- |
| yes | none | not set | works |
| no (empty `HOME`) | none | not set | fails with code `-32000` and "Authentication required" |
| no (empty `HOME`) | fake key | not set | fails with code `-32603` and "Failed to initialize session services" |
| yes | fake key | not set | works, so the CLI uses the saved login and ignores the key |
| yes | none | `memory` | fails with "Authentication required", so the CLI does not read the saved login |
| yes | fake key | `memory` | fails with "Failed to initialize session services". Also seen through beam in a real VS Code window. |
| yes | valid key | `memory` | UNVERIFIED |

Code reading of the same version explains the fourth row. In ACP mode, the CLI takes the access token of the saved login first. It logs in with the key only when that token is missing or expires within 5 minutes (`src/auth-refresh.ts` and `token-refresh-policy.js` in the bundle). After a key login, it writes the key and its tokens to the credential store, in place of the saved login. The interactive `agent` command then also uses the key.

The credential store is the macOS keychain by default. `AGENT_CLI_CREDENTIAL_STORE=file` selects an `auth.json` file in the home folder, and `memory` selects an empty store in memory (code reading, `src/utils/credential-store.ts`). Cursor's docs do not describe this variable. beam sets `memory` whenever it passes a key, so the key wins and the saved login stays unchanged.

## Prompt content

This section records how the CLI reads the content blocks of `session/prompt`. The code reading is of `processPrompt` in `9152.index.js` of CLI `2026.10.19-6bbf2c4`. The `context` probe scenario checked the rows marked verified on 2026-10-26. It sent a text file, a folder, a PNG file, a binary file and a file outside the project root, and asked the agent not to use tools. A later run on CLI `2026.10.22-27dcf5f` also sent two embedded resources. The code reading of `buildPromptResourceContext` in `7096.index.js` of that version matches. The logs are `probe-output/context.jsonl` and `probe-output/context-load.jsonl`. In the full probe run on CLI `2026.10.22-27dcf5f` (2026-10-26), the agent answered `unknown` for the folder name, where it had answered `docs`. The other five parts matched. Whether the CLI changed how it adds a folder link or the model answered differently is UNVERIFIED; the run happened once.

| Block | What the CLI does | Status |
| --- | --- | --- |
| `text` | Joins the text of all text blocks with a newline. | code reading |
| `resource_link` with a `file:` URI under the project root | Reads the file as UTF-8 and adds it after the text, under the line `Additional ACP context:`. Each file starts with the line `[ACP resource_link] <name> (<uri>)`. A file with more than 20,000 characters is cut, with a note about the cut. | verified once: the agent named the codeword in the file without a tool call. The limit is code reading. |
| `resource_link` to a folder | The read fails, so the CLI adds only the header line. | verified once: the agent named the folder |
| `resource_link` outside the project root, or with another scheme | Only the header line | verified once for a file outside the project root: the agent did not know its codeword |
| `resource_link` to a binary file | The CLI reads it as UTF-8 too, so the agent gets unreadable text. | code reading |
| `image` | Sends the image with the user message. Every model accepts the block, including the four that the server flags as without image support (see "Model image support"). | verified once: the agent named the color of a red PNG. The acceptance by flagged models was verified on 2026-10-27 (four models, one image each). |
| `resource` (embedded) | Adds the text after the `resource_link` files, under the header `[ACP embedded_resource] <uri>`, or a note for binary content. The 20,000-character cut applies too. The URI can have any scheme. `initialize` still reports `embeddedContext: false`. | verified once on CLI `2026.10.22-27dcf5f` on 2026-10-26: the agent named the codewords of a `file:` resource and a `beam:problems` resource without a tool call. The order and the cut are code reading. |

The project root is the nearest folder with `.git` at or above the process folder, or else the process folder (code reading, `src/utils/git.ts`). The check resolves the real paths of the file and the project root first (code reading, `src/acp/resource-link-security.ts`). The CLI gives no special meaning to `@path` in the text (code reading): the agent sees it as text.

The CLI stores the text with the inlined files as the user message. A replay sends it back as one `user_message_chunk`, with the user's text, the `Additional ACP context:` line and the file contents (verified once). The embedded resources and their header lines are in the same text (verified once on CLI `2026.10.22-27dcf5f`). The replay code sends an image only when the CLI stored the image data, not a blob ID (code reading). In the probe run, the replay had no image.

## Sessions and config options

`session/new` takes `cwd` and `mcpServers`. It returns `sessionId`, `modes`, `models` and `configOptions` (verified).

| Config option ID | Values | How to change | Status |
| --- | --- | --- | --- |
| `mode` | `agent`, `plan`, `ask` | `session/set_mode` or `session/set_config_option` | verified with `session/set_config_option`: the response has the new value, and the CLI sends `current_mode_update` |
| `model` | Depends on the model picker mode. Variants mode: full strings such as `composer-2.5[fast=true]`. Parameterized mode: plain names such as `composer-2.5`. | `session/set_config_option` with `configId: "model"` | verified |
| One option for each parameter of the selected model | Parameterized mode only. The option ID is the parameter name, for example `effort`, `reasoning`, `context` or `fast`. | `session/set_config_option` with the parameter name as `configId` | verified |

The model list depends on the account. On 2026-10-26 the test account had 46 models. The list is flat, without groups (verified). A client must read the list from `configOptions`. "Model picker modes" below has the details.

A new session starts in `agent` mode (verified). The CLI stores the mode for each session. The model and its parameters are one value for the whole agent process: a change applies to every session of the process (verified on CLI `2026.10.22-27dcf5f` on 2026-10-26; see "Several sessions in one process" and "Model picker modes"). The CLI saves the choice for later ACP sessions: in a temp `CURSOR_CONFIG_DIR` in variants mode, the change wrote `selectedModelVariantId` to `acp-config.json`, and `model`, `selectedModel`, `modelParameters` and `hasChangedDefaultModel` to `cli-config.json` (verified once on the same version). In parameterized mode, `acp-config.json` stayed `{}` and `cli-config.json` held the choice. A session in an empty config folder starts with the model `auto-smart[optimize_for=balanced]` (verified once). The interactive `agent` command reads the same `cli-config.json` for `approvalMode`. Whether it also uses the model that ACP set is UNVERIFIED.

`session/set_mode` rejects any other mode with "Invalid mode ID: … Valid modes: agent, plan, ask" (code reading). The CLI does not read the ACP field `additionalDirectories` in `session/new` (code reading); use the global flag `--add-dir` instead. A session created with `session/new` appears without a title in the `session/list` of the same agent process, even when it had no prompt (verified). "Chat history" has the details.

### Model picker modes

The CLI has two model picker modes. The client chooses the mode in `initialize`, with `clientCapabilities._meta.parameterizedModelPicker: true`. Without the flag, the CLI uses variants mode. The flag is not in Cursor's public ACP docs, as with `_meta.subagents`. The CLI code reads it in `clientSupportsParameterizedModelPicker()` and `getModelPickerMode()` in the bundle `7096.index.js` (code reading, CLI `2026.10.22-27dcf5f`).

Variants mode (no flag). The user checked it on CLI `2026.10.22-27dcf5f` on 2026-10-26, in an empty temp `CURSOR_CONFIG_DIR`. The concurrent probe run counted the 46 values and the 46 legacy IDs again.

| Fact | Status |
| --- | --- |
| The `model` option lists 46 full strings on this account, such as `claude-opus-5-5[context=300k,effort=medium,fast=false]`. `session/new` also returns the legacy `models.availableModels` with the same 46 IDs. | verified |
| Each string has one default effort level in its brackets, under three different parameter names: `effort=medium`, `reasoning_effort=high` and `reasoning=medium`. Some models have none. | verified |
| The option has no `_meta` and no parameter schema. | verified |
| `session/set_config_option` for `model` accepts only a value that is in the list, exactly. Anything else fails with `-32602 Invalid model value`: another effort level in the brackets, an unknown level (`effort=bogus`), a shortened value, a legacy ID (`claude-opus-5-5-high`), and the same values through the unstable `session/set_model`. | verified |
| There are no other config options. Setting `effort`, `reasoning`, `thought_level` or `fast` fails with `Unknown config option`. | verified |
| `agent --model '<value with overrides>' acp` is ignored: `session/new` still reports the saved model. | verified |
| `agent --list-models` and `agent models` print legacy IDs with one entry per effort level and fast flag, for example `claude-opus-5-5-low`, `-medium`, `-high`, `-xhigh` and `-max`, each with `-fast`. | verified |

So in variants mode, a client can change the effort only by selecting another listed string, and a string that differs only in the effort level is not listed. An earlier version of this page said that ACP cannot change the effort at all. That is true only for variants mode.

Parameterized mode (flag set). The user checked the first four rows on the same version and date. The probe scenario `parameterized` checked the other rows once on 2026-10-26, in an empty temp `CURSOR_CONFIG_DIR`, with no prompt.

| Fact | Status |
| --- | --- |
| The `model` option lists plain names: `claude-opus-5-5`, `gpt-5.6-sol`, `composer-2.5`, `auto-smart` and so on, 46 values. | verified |
| After a model is selected, the `session/new` and `session/set_config_option` responses contain one extra `select` option for each model parameter that has two or more values. A parameter with one value has no option. | verified |
| The option ID is the parameter name, so it differs between models. The stable cue is `category: "thought_level"`. The CLI sets it when the ID or the name of the parameter contains thinking, reasoning, thought or effort. | verified for the five models below; code reading for the rule |
| `session/set_config_option` accepts a listed value of such an option. An unknown value fails with `-32602`. In the user's check the error text was `Invalid value for effort: bogus`. The probe saw only `Invalid params` in the error message. | verified |
| The extra options appear and disappear when the model changes. The `session/set_config_option` response for the model lists the options of the new model. | verified |
| A full variants string (`claude-opus-5-5[context=300k,effort=medium,fast=false]`) as `model` fails with `-32602`. | verified once |
| The CLI sent no `config_option_update` and no other notification for any model or parameter change, in any session. Only a mode change sends `current_mode_update`. | verified once |

The option categories seen are `mode` (the mode), `model` (the model), `model_config` (parameters that are not about thinking) and `thought_level` (the effort level). The ACP schema v1 defines these four categories, allows other names, and says that a client must handle a missing or unknown category (`SessionConfigOptionCategory` in the SDK's `schema/v1/schema.json`). The category is for the user interface only, so a client must not need it for correctness.

The extra options of five models, as returned on 2026-10-26 on this account:

| Model | `thought_level` option | `model_config` options |
| --- | --- | --- |
| `claude-opus-5-5` | `effort`: low, medium (default), high, xhigh, max | `context`: 300k (default), 1m. `fast`: false (default), true. |
| `gpt-5.6-sol` | `reasoning`: none, low, medium (default), high, xhigh, max | `context`: 272k (default), 1m. `fast`: false (default), true. |
| `grok-4.7` | `reasoning_effort`: low, medium, high, xhigh | `context`: 256k, 500k. `fast`: false, true. |
| `composer-2.5` | none | `fast`: false, true. In an empty config, the default was true. |
| `gemini-3.1-pro` | none | none |

`grok-4.7` and `gemini-3.1-pro` come from the user's check. `auto-smart` has `optimize_for` (intelligence, balanced, cost) in the category `model_config`; it is the default model in an empty config, with `balanced`. `gpt-5.4-nano` has only `reasoning`: none, low, medium (default), high, xhigh. It has no `context` and no `fast` option.

The probe checked how the model and its parameters behave across models and sessions (one agent process, two sessions, `parameterized` scenario, verified once on CLI `2026.10.22-27dcf5f`):

| Question | Result | Status |
| --- | --- | --- |
| Does the effort of a model come back after another model was selected? | Yes. `claude-opus-5-5` effort was set to `high`, then `gpt-5.6-sol` was selected and its reasoning set to `none`. Selecting `claude-opus-5-5` again showed `effort=high`, and `gpt-5.6-sol` again showed `reasoning=none`. The default is not restored. | verified once |
| Is that memory in the config file? | Yes. `cli-config.json` in the temp folder had `modelParameters` with one entry for each model that was selected, with the last value of each parameter. | verified once |
| Does a second session in the same process start with the process's model and parameters? | Yes. `session/new` of S2, after S1 had `claude-opus-5-5` with `effort=high`, showed the same model and `effort=high`. So a new chat tab inherits them. | verified once |
| Does a change in session 1 show in session 2? | Yes. A call that sets the mode again returns all options. After S1 set `effort=max`, S2 showed `effort=max`. After S2 selected `composer-2.5`, S1 showed `composer-2.5` and its `fast` option, without `effort`. | verified once |
| Is a parameter per session or per process? | Per process, like the model. | verified once |
| Does the CLI notify the other session? | No. The scenario saw 0 `config_option_update` notifications. | verified once |

What the temp `cli-config.json` held afterwards: `model` and `selectedModel` with the last selected model and its parameters, `modelParameters` with the last values for each selected model, `modelSelectionHistory` with the selected models (`claude-opus-5-5`, `composer-2.5`, `gpt-5.6-sol`, `auto-smart`), and `hasChangedDefaultModel: true`. `acp-config.json` was `{}`. In variants mode it held `selectedModelVariantId`, so the two modes save the choice in different places. The file `cli-config.json` also holds the signed-in account (`authInfo`); do not copy it into a report.

The effort check with a real prompt. The `effort` scenario selected `gpt-5.4-nano`, set `reasoning` to `none` (default `medium`) and sent one prompt in Ask mode: "What is 17 times 23? Answer with just the number." (verified once on 2026-10-26, CLI `2026.10.22-27dcf5f`):

| Question | Result | Status |
| --- | --- | --- |
| What did the prompt show? | The reply was `391`. The turn took 2.6 s, and the first reply chunk came after 2.1 s. There was no `agent_thought_chunk`. The updates were one `agent_message_chunk` and one `session_info_update`. | verified once |
| Is there token or usage data? | No. No update had a usage or token field, there was no `usage_update`, and the prompt response was `{"stopReason":"end_turn"}`. A reasoning token count is not observable over ACP. The CLI keeps the context usage in its session store; see "Context usage". | verified once |
| Did the effort change the run? | UNVERIFIED. There is no baseline: only one prompt was allowed, and no earlier probe log has this model. A model with `reasoning: none` may also send no thought chunks for a task this small. | UNVERIFIED |
| Does `session/load` restore the effort? | The load response in a fresh agent process, with the same config folder, showed `reasoning=none` and the model `gpt-5.4-nano`. The session's `meta.json` has no model or effort field, and `cli-config.json` held `reasoning: none` for the model. So the value can come from the config folder alone. Whether the session restores it by itself is UNVERIFIED. | the restored value verified once; the source UNVERIFIED |
| Does the effort reach the user's real CLI config? | UNVERIFIED. The probes ran with temp config folders. The model reaches the real config (see above), and the parameters are in the same file, so they probably do too (code reading). | UNVERIFIED |

## Model image support

The server knows which models take images, and ACP does not pass that on. Checked on CLI `2026.10.22-27dcf5f` on 2026-10-27.

| Fact | Status |
| --- | --- |
| The CLI's `AvailableModels` protobuf has the field `supports_images` (field 10 of `AvailableModelsResponse.AvailableModel`), next to `supports_thinking`, `supports_agent` and `supports_plan_mode`. | code reading |
| The live `AvailableModels` response for this account lists 47 models and sets `supports_images` on all of them: 43 have it true and 4 have it false (`grok-4.7`, `composer-2.5`, `kimi-k2.7-code`, `deepseek-v41-flash-1017`). | verified once, through a local proxy that logged the gRPC-web response |
| ACP drops the flag. `session/new` returns `models.availableModels` as `{modelId, name}` only, and `cursor/list_available_models` returns `{value, name, configOptions}` only: 25 KB, no `supportsImages` and no `supports_images`. The CLI builds both from `{modelId: e.name, name: e.clientDisplayName || e.name}` (`buildModelsState` in `7096.index.js`, code reading). | verified once: both responses logged and searched |
| No config option, no `_meta` and no client capability carries the flag, so a client cannot know it before the turn. | verified once for the two responses above; code reading for the rest |
| The flag does not match what the model does. All four models with `supports_images: false` read a fresh image correctly: `composer-2.5` and `kimi-k2.7-code` returned the digits `4827`, `grok-4.7` and `deepseek-v41-flash-1017` returned `5913`, and `composer-2.5` also named four unusual quadrant colors (magenta, olive, teal, burnt orange). `deepseek-v41-flash-1017` ran a `Read` tool on the image's own asset path, and the other three ran no tool. `gpt-5-mini` (`supports_images: true`) named the same four colors, with hex values that were close but not exact. | verified once per model, on images that no model had seen |
| So beam keeps images enabled for every model, and no model switch turns them off. | decided 2026-10-27 |

## Chat history

The CLI stores each ACP session in `acp-sessions/<session ID>/` in its config folder, as `store.db` and `meta.json` (code reading). `meta.json` holds the session folder and the title. The `history` probe scenario checked the rows marked verified on CLI `2026.10.19-6bbf2c4` on 2026-10-26. It sent one prompt, then called `session/list` and `session/load` from a second agent process. The log is `probe-output/history-load.jsonl`.

| Behavior | Status |
| --- | --- |
| `session/list` with `cwd` returns the sessions whose session folder is `cwd`, with `sessionId`, `cwd`, `title` and `updatedAt`. | verified |
| A second agent process lists and loads a session that another agent process created. | verified |
| `session/new` writes only `meta.json`. The first prompt adds `store.db`. `session/list` returns the stored sessions that have a `store.db`, plus the sessions in the memory of the agent process. A session without a prompt is therefore listed only by the agent process that created it. | verified: 15 untitled monorepo session folders had no `store.db`, and a new agent process listed 10 sessions, none untitled. The rule is code reading. |
| The list is sorted newest first. `updatedAt` is the modification time of `store.db`. | code reading |
| The CLI rejects a `cursor` parameter and returns no `nextCursor`. | code reading |
| A session has no title until its first prompt. The CLI then asks Cursor's server for a name and sends `session_info_update` with the title. If the naming fails, the CLI tries again at the next prompt. | The title is verified; the retry is code reading. In the full probe run on CLI `2026.10.22-27dcf5f` (2026-10-26), the `history` session got no title and no `session_info_update`, while the other scenarios of the run got titles (verified once). |
| `session/load` sends the replay as `session/update` notifications, then sends its response. | verified |
| The load response has `configOptions` with a mode and a model. The CLI restores the chat's stored mode and the model that the chat used last. The model applies to the whole agent process. | `configOptions` verified; the restore is code reading |
| `initialize` advertises no `session/delete`, `session/resume` or `session/close`. ACP has no method to rename a session. | verified |

The replay sends these updates for each turn, in order (verified for one turn with a shell command):

1. One `user_message_chunk` with the whole text of the user message, including the text of `resource_link` files; see "Prompt content". The code sends stored image data as more `user_message_chunk` entries (code reading), but one run with a PNG had none.
2. The steps of the turn: `agent_thought_chunk` for reasoning and `agent_message_chunk` for reply text. Each tool call is a `tool_call` with status `pending`, then a `tool_call_update` with status `completed`. Tool call IDs are `replay-<turn index>-<step index>`. A replayed edit has the same `kind`, `title`, `locations` and `rawInput.path` as a live one, and its completed update has the `diff` entry with the whole text of the file before and after the edit (verified on CLI `2026.10.22-27dcf5f`, 2026-10-26, in two stored sessions with 31 edits: the `oldText` of each edit was the `newText` of the file's previous edit, and three created files had `-- /dev/null` and a `++ b/<path>` header line). beam shows this as the edit card's own diff (`changeFromDiff` in `src/review.ts`).
3. For a subagent, `subagent_spawned` and `subagent_state_update` (code reading).

A live turn has no `user_message_chunk`: the six probe logs of live turns contain none. A replayed reply arrives in fewer, longer chunks than the live reply.

## Context usage

The CLI sends no usage over ACP: it never sends `usage_update`, and the `session/prompt` response has only `stopReason`. It keeps the numbers in the session store, and `src/usage.ts` reads them. The `usage` probe scenario (two prompts with `composer-2.5[fast=true]` and a temp config folder, with a timeline of the store) and `usage-read` (no prompt) checked the rows marked verified, on CLI `2026.10.22-27dcf5f` on 2026-10-26.

| Behavior | Status |
| --- | --- |
| An ACP session's store is `<config dir>/acp-sessions/<session ID>/store.db` with a `meta.json` next to it. The config folder is `CURSOR_CONFIG_DIR`, else `$XDG_CONFIG_HOME/cursor`, else `~/.cursor` (code reading). With a temp `CURSOR_CONFIG_DIR`, the session was in the temp folder and not in `~/.cursor`. Interactive CLI chats use `chats/<md5 of the folder>/<chat ID>/store.db` with the same format; ACP sessions do not appear there. | verified once |
| The store is SQLite in WAL mode. After two prompts, `store.db` was 4 KB and `store.db-wal` was 440 KB, so a reader has to apply the WAL. 28 of the 83 readable stores of the test monorepo had a WAL file. | verified |
| Layout: `meta` has JSON (as hex text) with `latestRootBlobId`; `blobs(id, data)` has the blob with that ID; the blob is the protobuf message `ConversationStateStructure`. Its field 5 is `token_details`: `used_tokens` 1, `max_tokens` 2, `breakdown` 3 and `prompt_context_usage_tree` 4. `breakdown` has `total_used_tokens` 1, `max_tokens` 2 and `categories` 3, each with `id` 1, `label` 2, `estimated_tokens` 3 and `character_count` 4. | The field numbers come from reading the protobuf bytes of real stores; the decode worked on 58 of 60 ACP stores (the other two had no `token_details`) |
| The category IDs are `system_prompt`, `tools`, `rules`, `skills`, `mcp`, `subagents`, `summarized_conversation` and `conversation`,. Each category has a label, which beam shows. beam hides a category with 0 tokens. | verified |
| `used_tokens` is the sum of the category tokens. | verified |
| `max_tokens` is the model's window. The values 200,000, 300,000 and 1,000,000 were seen. | verified |
| `prompt_context_usage_tree` (per-item nodes) was absent from all 60 ACP stores that were checked. | verified |
| `session/new` writes no usage. In the probe the store first had usage about 2.6 s after the prompt, after the first step. It changed after each later step. Reads 0, 300 and 1500 ms after the prompt response gave the same value, so the value at the response is final. | verified once |

## Process folder and session folder

The CLI uses two folders. The process folder is where the agent process started, or the folder given with `--workspace`. The session folder is the `cwd` in `session/new`.

| Behavior | Uses | Evidence |
| --- | --- | --- |
| Shell commands, with approval mode `unrestricted` | session folder | verified: `pwd` printed the session folder |
| File search and file read tools | session folder | verified |
| `AGENTS.md` and `.cursor/rules` (`alwaysApply: true`) | process folder | verified: `scripts/rules-probe.mts` |
| `--workspace <folder>` | sets the folder for rules, like the process folder | verified |
| `--trust` | no effect on rule loading | verified |
| Shell commands that ran after an approval, with approval mode `allowlist` | process folder | verified once on CLI `2026.10.19-6bbf2c4`: `cat hello.txt` failed with "No such file or directory" |
| The same, on CLI `2026.10.22-27dcf5f` with the default config (approval mode `allowlist`, empty `CURSOR_CONFIG_DIR`) | session folder | verified on 2026-10-26: after an approval, `cat hello.txt` printed the file and `pwd` printed the session folder, while the process folder was another folder. This contradicts the row above. The cause is UNVERIFIED: the CLI version, or a setting in the user's config. |
| MCP servers from `.cursor/mcp.json` | process folder | documented |
| MCP servers of the project's `.cursor/mcp.json` need an approval, and `agent acp` skips an unapproved one without a word | the git root of the process folder (the `.cursor/mcp.json` there, and `<data dir>/projects/<root>/mcp-approvals.json`) | code reading of CLI `2026.10.22-27dcf5f`: `agent` shows "MCP Server Approval Required" (the user saw it on 2026-10-26, after installing graft), while the ACP code builds its MCP loader with approvals on and has no prompt. Not run against the real ACP CLI. `~/.cursor/mcp.json` needs no approval. |

An approval is the entry `<name>-<first 16 hex digits of sha256(JSON.stringify({ path: <git root>, server: <config> }))>` in `mcp-approvals.json`, so a changed config needs a new approval. The CLI replaces `${env:NAME}` in every string of the config first, and leaves it when the variable is unset; `${workspaceFolder}` and `${userHome}` stay. Verified against `agent mcp enable` on 2026-10-26 for a plain server, `${env:…}` in `env`, `args`, `command`, `url` and `headers`, and `type: http`. `agent mcp enable <name>` in the project writes the entry; `<data dir>` is `$CURSOR_DATA_DIR`, else `~/.cursor`. The CLI reads the file once, when its process starts. `mcp-disabled.json` in the same folder lists servers that are neither loaded nor asked about.

`scripts/rules-probe.mts` asks for two codewords. Only `AGENTS.md` and an always-apply rule contain them. The results:

| How the agent process started | Rules seen |
| --- | --- |
| Process folder = session folder | both |
| Process folder elsewhere, with `--trust` | neither |
| Process folder = session folder, with `--trust` | both |
| Process folder elsewhere, with `--workspace <session folder> --trust` | both |

The conclusion: start the agent process in the agent root, and send the same folder as the session folder.

## Approval mode and permission prompts

The CLI reads `approvalMode` from `~/.cursor/cli-config.json`, and the agent process uses the same file (verified).

| Approval mode | Shell commands | Edits | Deletes |
| --- | --- | --- | --- |
| `unrestricted` ("Run Everything") | no permission prompt | no permission prompt | permission prompt (verified once) |
| `allowlist` | permission prompt unless the command is in `permissions.allow` | no permission prompt | UNVERIFIED |

A permission prompt offers the options `allow-once`, `allow-always` and `reject-once` (verified, also documented). Its tool call content is text such as "Not in allowlist: cat". The permission prompt of a delete has tool call kind `edit`, although the tool call itself has kind `delete` (verified once). If the client never answers, the tool call waits (documented). Web search and web fetch use the same three options (code reading). Their "Allow always" adds the fetch's domain or the search's exact query to `permissions.allow` (`requestWebPermission`, code reading on `2026.10.22-27dcf5f`), so every new query asks again. beam therefore keeps its own "always" for web search (`beam.allowWebSearch` in the global state) and answers later search requests with `allow-once` without a card.

`CURSOR_CONFIG_DIR` makes the CLI read `cli-config.json` from another folder, and the saved login still works (verified). This is the safe way to test permission prompts without changing the user's config. An empty folder is enough: on CLI `2026.10.22-27dcf5f` the CLI wrote a default `cli-config.json` there, with `approvalMode` `allowlist` and `permissions.allow` `["Shell(ls)"]`, so `pwd`, `cat` and `find` asked for permission (verified on 2026-10-26). The plans of Plan mode did not follow the variable: the `plan` scenario still saved its plan file in `~/.cursor/plans/` (verified once).

## Edits and shell commands

The CLI never calls the client methods `fs/read_text_file`, `fs/write_text_file` or `terminal/*`. A probe saw zero calls with all three capabilities advertised (verified). The ACP layer has no such calls (code reading). The CLI writes files and runs commands itself.

| Tool call | `kind` | Title | Payload |
| --- | --- | --- | --- |
| Edit | `edit` | First "Edit File", then ``Edit `<absolute path>` `` | The first `tool_call` has an empty `rawInput`. A `tool_call_update` adds the path title, `locations` and `rawInput.path`. The completed update has a `diff` entry in `content` with `path`, `oldText` and `newText`. |
| Delete | `delete` | First "Delete File", then ``Delete `<absolute path>` `` | Like an edit. In the completed update's `diff` entry, `oldText` is the file path and `newText` is empty (verified once). |
| Shell command | `execute` | the command in backticks | `rawInput.command`; `rawOutput` has `exitCode`, `stdout` and `stderr` |
| File search | `search` | for example ``Find `*.json` `` | `locations`; `rawOutput` has `totalFiles` and `truncated` |
| File read | `read` | `Read <absolute path>`, sometimes with a line range such as `(1 - 30)` | `locations`; `rawOutput.content` |
| Subagent | `other` | `Task: <description>` | `rawInput.prompt`; `rawOutput` has `durationMs` and `isBackground` |

A tool call's title can change in a later `tool_call_update`, so the client must update the title it shows. The `diff` entry is not always the full file. If the CLI has the full file contents, `oldText` and `newText` hold them. Otherwise the CLI builds them from a unified diff string: hunks joined with `...`, with diff header lines kept as text (code reading). For a new file in two probe runs, `oldText` was `-- /dev/null` and `newText` started with a diff header (verified). In the `edit-review` run, the new file's `newText` had no final newline, but the file on disk had one.

The `edit-review` probe scenario checked when the path of a change arrives, on CLI `2026.10.19-6bbf2c4` on 2026-10-26. It edited two files, created one and deleted one, and read each file when its path arrived. Each path arrived in a `tool_call_update` at status `pending`, and each file still had its old contents (verified once). Edit tool calls can run in parallel: the new file's tool call completed after the delete that came after it. The log is `probe-output/edit-review.jsonl`.

## Background processes

During a session with a prompt, the agent process starts `node index.js worker-server` from the CLI's install folder (verified on 2026-10-26). The worker server is detached. Its stdin, stdout and stderr are `/dev/null`, and its parent becomes PID 1 when the agent process exits. One worker server was still running 1 minute 44 seconds after beam stopped the agent process. It had exited by itself 8 minutes after it started (verified once). In a later run, one exited less than 6 minutes after it started (verified once). An agent process that received only `initialize` left no worker server (verified once). Whether several agent processes share one worker server is UNVERIFIED.

The agent can start a background shell command over ACP with no client support. The `background` probe (CLI `2026.10.22-27dcf5f`, 2026-10-30, composer-2.5, 1 prompt) asked for `sleep 20 && echo finished > done.txt` that outlives the shell call. The model named its shell tool's parameters `command`, `working_directory`, `description`, `block_until_ms`, `notify_on_output`, `request_smart_mode_approval` and `smart_mode_block_reason`, and used `block_until_ms: 0`. The tool call completed after 2 seconds, the prompt ended after 13 seconds with the `sleep` still running, and `done.txt` existed 25 seconds later (verified once). The client cannot tell such a call from a foreground one: `rawInput` has only `command`, and `rawOutput` is `{"exitCode":0,"stdout":"","stderr":""}`. In the CLI, a shell with `notify_on_output` keeps the prompt open until the shell ends, and a finished background shell makes the agent run a follow-up step inside the same prompt (`background-completion-drain.ts`, code reading). Whether a background shell survives the end of its agent process (beam stops it when a chat closes) is UNVERIFIED.

Only the CLI's terminal file shows a background shell. The CLI writes `<data dir>/projects/<session folder with every other character as "-">/terminals/<shell ID>.txt` for each background shell, including a foreground shell that it moves to the background at its timeout (code reading; one file seen in the probe run). The file starts with a `---` header: `pid`, `cwd`, `command`, `title` (JSON strings), `status` (`running`, `succeeded`, `failed` or `aborted`), `started_at` and `running_for_ms`, which the CLI rewrites in place while the shell runs. The output follows, and at the end the CLI adds a `---` footer with `exit_code` (or `error`), `elapsed_ms` and `ended_at`. The file has no tool call ID. A foreground shell gets no file. `src/background-shells.ts` reads it, and `ChatController.watchShell` matches it to a completed shell tool call by its command and its start time.

## Subagents

The client must send `clientCapabilities._meta.subagents: true` (or `clientCapabilities.subagents`) in `initialize` (code reading, then verified). Without it, the CLI sends no subagent updates. Cursor's docs mention only `cursor/task`. They do not describe the other updates in this section.

The probe runs in this section used CLI `2026.10.22-27dcf5f` on 2026-10-26, with `composer-2.5[fast=true]` and an empty temp `CURSOR_CONFIG_DIR`. The scenarios were `subagent` (one subagent), `subagent-parallel` (two subagents in one step) and `subagent-cancel` (the turn is cancelled 2.5 seconds after the spawn). Four subagents ran in total. The logs are `probe-output/subagent.jsonl`, `subagent-parallel.jsonl` and `subagent-cancel.jsonl`. `pnpm probe --summarize-log=subagent` prints the summary of a saved log again, without a prompt.

The order of events for one subagent (verified in all three scenarios; times are from the `subagent` run):

1. `tool_call` with kind `other`, the title `Task: <description>` and status `pending`, at +4.7 s. A `tool_call_update` with status `in_progress` follows 1 ms later.
2. `session/update` with `subagent_spawned`, 8 ms after the `tool_call`. The CLI sends it to the parent session.
3. `session/update` notifications whose `sessionId` is the `subagentSessionId`. The first one came 1.5 to 2.1 seconds after the spawn.
4. `session/update` with `subagent_state_update`, to the parent session, at +12.6 s.
5. `tool_call_update` for the Task tool call, with status `completed`, 0.6 to 0.7 seconds after the state update (+13.3 s).
6. The `cursor/task` notification, 1 to 2 ms after step 5. An earlier version of this page put it second. In all three runs it came after the completed update, or not at all (see "Cancel").

`subagent_spawned` and `subagent_state_update` are not in the ACP v1 schema. The Architecture page, section "Unknown session updates", explains how beam keeps them.

The fields of the three messages (verified; `cursor/task` came for three of the four subagents):

| Message | Fields |
| --- | --- |
| `subagent_spawned` | `subagentSessionId`, `name` (`generalPurpose` every time), `task` (the first 80 characters of the prompt), `capabilities` (`{}`) and `_meta.cursor` with exactly `toolCallId`, `agentId` and `model` (`composer-2.5-fast`). |
| `subagent_state_update` | `subagentSessionId`, `state` and `_meta.cursor` with the same three keys. It has no result text and no timestamp. |
| `cursor/task` | `toolCallId`, `description`, `prompt`, `subagentType`, `model`, `agentId` and `durationMs`. |

`_meta.cursor.toolCallId` equals the ID of the parent's `Task: …` tool call, for all four subagents. With two subagents in one step, each one points to its own tool call. `_meta.cursor.agentId` equals `subagentSessionId` (verified, four times). The CLI sends both messages to the parent session. For a nested subagent, it sends them to the session of the subagent that started it, and a second run of the same subagent gets the session ID `<agentId>.<run number>` (code reading, `7096.index.js`).

The `state` values:

| Value | Status |
| --- | --- |
| `completed` | verified for three subagents. The CLI sends it for the tool status `completed` (code reading). |
| `cancelled` | verified once: the parent turn was cancelled. The CLI sends it for the tool status `aborted` (code reading). |
| `failed` | code reading only: the tool status `error`. No run provoked it. |
| `disconnected` | code reading only: the CLI sends it when it drops the child. No run provoked it. |
| none | code reading: a subagent with the tool status `background` sends no state at that point. |

What the subagent session sends (verified, four subagents):

| Question | Answer |
| --- | --- |
| Which update kinds have the subagent's session ID? | Only `agent_thought_chunk`, `agent_message_chunk`, `tool_call` and `tool_call_update`. No `available_commands_update`, `session_info_update` or `user_message_chunk`. |
| Does the subagent's own `agent_message_chunk` text hold its final result? | Yes, in every run. The text was exactly the answer: `4` in one chunk, `# scratch` in two chunks. The Task prompts asked for the result only. A subagent that also writes commentary is UNVERIFIED. |
| Does the parent's Task tool call hold the result? | No. Its `rawOutput` has only `durationMs` and `isBackground`, and it has no `content`. The result is only in the subagent's own message chunks, and in the parent's later message chunks, where the agent repeats it. |
| Do the subagent's tool calls look like the parent's? | Yes. They have `kind`, `title`, `status`, `rawInput` and, when finished, `rawOutput`. `mergeToolCall` in `src/tools.ts` gave the right kind, title, status, command and locations for all four tool calls. Their IDs never appear in the parent session. |
| Which kinds and titles? | `execute`, titled with the command in backticks, with `rawInput.command` and a `rawOutput` with `exitCode`, `stdout` and `stderr`, and no `locations`. `read`, titled `Read <absolute path> (1 - 1)`, with `locations`, `rawInput.path` and `rawOutput.content`. Edit, delete and search tool calls of a subagent are UNVERIFIED. |
| Where does a subagent's permission request go? | `request.sessionId` is the parent session, not the subagent. `toolCall.toolCallId` is the ID of the subagent's own tool call, which the subagent session announced. Verified for three requests. |

Parallel subagents (verified once). The prompt asked for two Task tool calls in one step. Both `Task` tool calls and both `subagent_spawned` messages arrived within 11 ms of each other, at +2.8 s. The own updates of the two subagents were interleaved from +4.3 s to +6.9 s. The states arrived at +7.1 s and +7.3 s, and the Task tool calls completed at +7.8 s and +8.0 s. The subagents ran at the same time.

Cancel (verified once). The probe sent `session/cancel` 2.5 seconds after the spawn. The parent turn ended with `stopReason: cancelled`. The subagent had sent 78 message chunks when the probe sent the cancel, and 3 more arrived right after. The state `cancelled` arrived 11 ms after the cancel, in the same millisecond as the end of the parent turn. The Task tool call stayed at status `in_progress`: the CLI sent no completed update and no `cursor/task`. A client must close the Task tool call itself when a turn ends with `cancelled`.

## Several sessions in one process

One agent process can hold several sessions and run their turns at the same time. The `concurrent` probe scenario checked this once on CLI `2026.10.22-27dcf5f` on 2026-10-26. It starts one agent process in a scratch git folder, with a fresh temp `CURSOR_CONFIG_DIR` because it changes the model. It creates three sessions in that folder: S0, A and B. It sends 10 prompts with `composer-2.5[fast=true]`: S0 twice, A and B at the same time, B alone, A and B with a cancel, A again, and A and B for permission prompts. The probe writes `probe-output/concurrent.jsonl` and prints its results to the console; the console output of the run on 2026-10-26 is `probe-output/concurrent-run.txt`. The scenario starts its agent process in variants mode, without `parameterizedModelPicker`, as the run on 2026-10-26 did. Run the scenario with `--only=concurrent`; it refuses to run without a temp `CURSOR_CONFIG_DIR`. The raw log of that run is lost, so the chunk timings and the "announced the tool call" check in the table below come from an analysis of the log, made before the loss.

| Question | Result | Status |
| --- | --- | --- |
| Do two turns run at the same time? | Yes. A and B got their prompts in the same millisecond. Both ended with `end_turn`, after 2.2 s and 2.5 s. One prompt alone took 2.3 s, both times. | verified once |
| Does each session get only its own text? | Yes. A got `ALPHA` and B got `BETA`. No update carried the wrong `sessionId`. | verified once |
| Is the mode per session? | Yes. 10 mode changes and reads: every `current_mode_update` had the session ID of the call, and no other session's mode changed. A call that sets the current mode again also sends `current_mode_update`. A mode change takes 0.8 to 1.0 s. | verified once |
| Is the model per process? | Yes. Setting `model` on S0 changed it for A and B (read back with a call that sets the mode again, whose response lists all options). A session created afterwards started with the changed model. The CLI sent no `config_option_update` and no other notification for a model change, to any session. So a client must read the model of the other sessions itself. A model change takes 1.3 to 1.8 s. | verified once |
| Does a model change reach a turn that is running? | UNVERIFIED. The request went out when B had 49 of its 50 chunks. B's last chunk came 10 ms later, and B's turn ended 0.4 s after the request, with `end_turn` and the full text. The CLI answered the request after B's turn had ended, so the read-back of B's model also came too late. The model answers about 200 lines per second, so the first run missed the turn. The scenario now counts higher and has not run again. | UNVERIFIED |
| Does `session/cancel` for one session end only that session? | A ended with `cancelled` 5 ms after the cancel, with 1 more chunk. A answered a new prompt normally afterwards (`end_turn`). B's turn had ended 0.4 s before the cancel, so the effect on a turn that is still running is UNVERIFIED. | A verified once; B UNVERIFIED |
| Does a permission request name its session? | Yes. All 5 requests had the `sessionId` of the session whose tool call asked, and that session had announced the tool call. For a subagent, it is the parent session; see "Subagents". | verified once |
| Can two permission requests be open at once, and be answered in any order? | Yes. A's request came first. B's came 0.5 s later, and the client answered B first, then A, 0.5 s later. Both turns went on and ended with `end_turn`. After the rejection the agent asked again three times, and the client rejected each time. | verified once |
| How long does `session/new` take? | The first took 8.8 s. The second and third took 1.0 s and 1.1 s. | verified once |

Sessions in one process share the process folder, so they share the rules that the CLI read from it (see "Process folder and session folder"). Whether sessions with different session folders work in one process is UNVERIFIED. All three sessions used the same folder. Whether several agent processes share one `worker-server` is also UNVERIFIED.

## A prompt while a turn runs

ACP has no steer, and the CLI has no queue. Read in the CLI's bundle (`2026.10.22-27dcf5f`, 2026-10-26, code reading, not run): `handlePrompt` starts with `this.pendingPromptCancel?.()`, which cancels the session's running prompt, then starts the new one. A second `session/prompt` for a session with a running turn therefore ends the first turn with `cancelled` and does not queue. `session/cancel` calls the same `pendingPromptCancel`, and does nothing when no prompt runs, so a cancel that arrives before beam has sent its prompt must be remembered by beam (`stopRequested`). The cancelled turn's own work may still be winding down when the new prompt starts, so beam waits for the response of the first prompt before it sends the next one. beam builds Queue, Interrupt and Steer on this; see "Messages while a turn runs" in the architecture page. A turn that is cancelled soon after its prompt was sent can lose the user message: in the store of one real session (`acp-sessions/<id>/store.db`, 2026-10-26) the messages of a turn that had run for a while and of the later turns were stored, and the message of a turn that was cancelled almost at once was not (a search of the store and its WAL for its text found nothing). The agent then could not name it. That is why beam repeats the stopped messages in the steering note. Why the message is dropped, and after how long a cancelled turn keeps it, is UNVERIFIED (one observation). Whether the agent follows the steering note is UNVERIFIED.

## Several agent processes

beam starts one agent process for each chat, because the model belongs to the process. The `isolation` probe scenario checked this on CLI `2026.10.22-27dcf5f` on 2026-10-26. It sends no prompt. It starts two `agent acp` processes in a scratch folder with one empty temp `CURSOR_CONFIG_DIR`, and a third one afterwards.

| Question | Answer | Status |
| --- | --- | --- |
| Does a model change in process 1 reach process 2? | No. Process 1 set `claude-opus-5-5`, and a read-back showed `claude-opus-5-5` in process 1 and `auto-smart` in process 2. | verified once |
| Do two processes that change the model at the same time keep their own models? | Yes. In 6 rounds, each process read back the model that it had set, and `cli-config.json` was valid JSON after every round. | verified once |
| What does `cli-config.json` hold afterwards? | The model of the process that wrote last (`model` and `selectedModel`). | verified once |
| Which model does a new process start with? | The one in `cli-config.json`, so the last model that any process wrote (`composer-2.5` in the run). The process does not follow later writes of other processes. | verified once |

### The model of a session

The CLI keeps the model per agent process, not per session. A separate run of `agent acp` against an empty temp `CURSOR_CONFIG_DIR` (2026-10-27, CLI `2026.10.22-27dcf5f`, no prompts) made the two consequences visible that beam has to work around.

| Question | Answer | Status |
| --- | --- | --- |
| Does `session/new` take a model? | No. The ACP `NewSessionRequest` has only `cwd`, `additionalDirectories`, `mcpServers` and `_meta`. `_meta` with `{"model":"composer-2.5"}`, `{"modelId":"composer-2.5"}` and `{"model":"composer-2.5","parameters":{"fast":"true"}}` was ignored: every session came back with `auto-smart`. | verified once |
| Does `agent acp --model <name>` work? | Yes. The first session came back with `composer-2.5`, and `cli-config.json` held it. A name that the CLI does not list stops the process at its start, so beam does not use the flag. | verified once |
| Is the model of `set_config_option` per session? | No. `setSessionConfigOption` calls `syncSessionsToCurrentModel()` after the change, which calls `session.setCurrentModel(...)` on every session of the process. Setting a second session to `composer-2.5` changed the first one from `claude-opus-5-5` to `composer-2.5` on its next read-back. | verified once |
| Does `session/load` restore the session's own model? | No. `loadSession` calls `initializeSessionState`, which ends with `agentSession.setCurrentModel(<the process's model>)`. The loaded session takes the process model, whichever model the session had when it was stored. | code reading, and a load in a second process that reported `Invalid params` |
| Does the CLI send `config_option_update`? | Not in any probe log, and no such notification in the bundle (code reading). beam still handles it. | UNVERIFIED |
| Does `session/list` of one process show the sessions of another? | UNVERIFIED. The scenario sends no prompt, and the CLI stores a session only at its first prompt. | UNVERIFIED |
| Is the memory use of 8 processes acceptable? | UNVERIFIED. | UNVERIFIED |

So beam cannot rely on the CLI's saved model for a new chat: it keeps the user's last choice for each workspace itself and sets it after `session/new`.

## Cursor extension methods

| Method | Type (documented) | beam today |
| --- | --- | --- |
| `cursor/ask_question` | blocking request | Shows a question card and answers `answered`, `skipped` or `cancelled`. A request without questions, or with a question that has no options, gets method-not-found, and the CLI then asks each single-choice question as a permission prompt, with one option per answer plus "Skip" (code reading). The CLI never sent the request in any probe run. See "Questions". |
| `cursor/create_plan` | blocking request | Shows a plan card and answers `accepted` (Build) or `rejected` (Reject) when the user decides, or `cancelled` when the turn stops. The agent waits meanwhile. See "Plan mode". |
| `cursor/update_todos` | notification | Shows the to-do bar above the input box. See "To-do list". |
| `cursor/task` | notification | Writes the method name to the output channel. It arrives after the Task tool call is completed, and not at all after a cancel. Subagent cards use `subagent_spawned` instead. |
| `cursor/generate_image` | notification | Writes the method name to the output channel. |
| `cursor/list_available_models` | not documented; present in the CLI code (code reading) | Used for the parameters of every model: `{models: [{value, name, configOptions}]}`, so a client can show the effort levels of a model that its session has not selected. Read once per run, after the first session of a chat. It has no image flag; see "Model image support". |

On 2026-10-27 the account's list held 47 models, 39 of them with a `thought_level` option. `configOptions` has the same shape as the `select` options of `session/new`, so `selectOptions` in `src/chat.ts` reads both. `AgentProcess.listModels` sends the request without a session ID.

## The model of a Task subagent

The Task tool takes a `model` string and no effort argument (code reading of the CLI bundle `7096.index.js`, CLI `2026.10.22-27dcf5f`). The probe scenario `subagent-model` checked it on 2026-10-27 with 5 real prompts (parent `composer-2.5[fast=true]`, empty temp `CURSOR_CONFIG_DIR`; logs in `probe-output/subagent-model-*.jsonl`):

| Asked for | Result |
| --- | --- |
| `model: "composer-2.5-fast"` (the parent's own model, at its saved level) | 1 subagent, `_meta.cursor.model` = `composer-2.5-fast`, `cursor/task.model` the same (verified twice) |
| no `model` | 1 subagent, on the parent's model `composer-2.5-fast` |
| `model: "grok-4.7-high-fast"` (another model, at its saved level) | 1 subagent, `_meta.cursor.model` = `grok-4.7-high-fast` (verified twice) |
| `model: "not-a-real-model-id"` | rejected before any subagent ran: `Invalid model selection "not-a-real-model-id". Model could not be resolved to a valid subagent model.` The reply listed the allowed slugs. |
| `model: "grok-4.7-high"` | rejected: `grok-4.7` is saved as `high` **and fast**, and only the fast ID is listed |
| `model: "grok-4.7-medium"` | rejected |
| `model: "claude-opus-5-5-high"` | rejected |
| `model: "grok-4.7"` (plain parameterized name) | rejected |

So the Task tool accepts one legacy ID per model and no other: the model at the parameters that `cli-config.json` saved for it, fast flag included. The set of allowed models is small — on that account 7 of the 47 in `cursor/list_available_models`, each at one level: `claude-opus-5-5-medium`, `claude-sonnet-5-5-high`, `cursor-grok-4.6-high-fast`, `gemini-4-argon-medium`, `gpt-5.6-sol-medium`, `grok-4.7-high-fast`, `muse-wonder-1.0-high`. A plain name and every other effort or fast setting fail, so **a subagent cannot be given an effort other than the model's saved one** — the effort flyout of the plan picker was removed for that reason. `executorSlug` builds the ID from the saved level (with `-fast`) and accepts it only when `agent --list-models` prints it; `executorChoices` keeps one ID per model. `agent --list-models` prints 270 IDs, most of them for levels that the Task tool then rejects.

`cursor/list_available_models` has no flag that marks the 7 allowed models (verified: the entries differ only in `value`, `name` and `configOptions`), so beam cannot offer only them without a real call to the Task tool. The plan picker lists the models that have a slug and sends it; a model outside the 7 is refused by the CLI with the error above. The error lists the allowed slugs, but the parent agent's prompt lists them too, so a parent usually refuses a model off the list before it calls Task (seen 2026-10-27 with `deepseek-v41-flash-1017-high`), and no error reaches beam. beam therefore asks the agent to list them. It tried a hidden probe session that forced a refused Task call; the agent declined the call (the user saw "the agent did not call the Task tool with the probe model", 2026-10-27), so that was removed. The first Plan mode message of a run now gets `PLAN_MODELS_NOTE` (`src/chats.ts`) after it: "list the model slugs that the `model` parameter of your Task tool allows, from your instructions: one per line, in backticks. Then write the plan." The note is not shown in the thread or in a replay (`withPlanModels`, `stripPlanModels`), but the agent's list is part of its reply and shows. `ChatController.learnAllowed` reads the words in backticks (`listedSlugs`) at the plan card or at the end of the turn, and the picker keeps the models whose ID is listed (`allowedOnly`); a reply that lists none of them leaves the picker as it was. One try per run. Run only against the fake CLI (UNVERIFIED with the real one): whether the agent answers the note, and whether it lists the slugs as written (the forum shows `composer-2.5{,-fast}`, which would not match `composer-2.5-fast`).

`cursor/list_available_models` reports every model at its default parameters, not at the saved ones (checked 2026-10-27 with a read-only script: `claude-opus-5-5` effort `medium`, `claude-sonnet-5-5` `high` and `muse-wonder-1.0` `high`, while `cli-config.json` held `max`, `xhigh` and `xhigh`). The first picker built its IDs from those defaults, so a model whose saved level differed from its default got an ID that the Task tool refuses, and the agent's list then dropped it. `withSavedParameters` (`src/models.ts`) puts the `modelParameters` of `cli-config.json` (`readSavedParameters`, `src/acp/agent.ts`) into the catalog before `executorChoices` runs. The saved levels are read once per run, at the first plan card.

Where the list comes from (CLI `2026.10.22-27dcf5f`, bundle code reading, 2026-10-27; Cursor staff say the same on the forum): the CLI sends the server `selectedSubagentModels`, the models of `modelManager.getParameterizedModels()` with `supportsAgent && (defaultOn ?? false)`, each with its saved parameters (`getParametersForModel`). The server builds the allowed slugs and the error text; neither string is in the bundle. `supportsAgent` and `defaultOn` are not in the `cursor/list_available_models` entries, so beam has no flag. Staff call the one-level-per-model rule and the `defaultOn` filter known issues. Staff's workaround is `model: "inherit"` or no `model`, which is "Same as chat".

Cursor's docs define the request and response formats of the first five methods.

## To-do list

`cursor/update_todos` is a notification with `toolCallId`, `todos` and `merge`; it has no session ID, so beam gives it to the chat of the agent process that sent it. The `todos` entries have `id`, `content` and `status` (`pending`, `in_progress`, `completed`; `cancelled` is in beam's type but was not seen). With `merge: false` the list replaces the old one; with `merge: true` the entries update those with the same `id`, and new IDs are appended (the CLI sent only the changed items). The `todos` probe (CLI `2026.10.22-27dcf5f`, 2026-10-26, `composer-2.5[fast=true]`, Agent mode, one prompt) saw one full list and three merges, each 0.1 to 0.3 seconds after the tool call `Update TODOs: …` (kind `other`) finished. That tool call's `rawInput.todos` holds the same items, with `status` `TODO_STATUS_IN_PROGRESS`, `TODO_STATUS_PENDING` and so on, and `createdAt`, `updatedAt` and `dependencies`. The log is `probe-output/todos.jsonl`.

`session/load` replays no `cursor/update_todos` notification, only the `Update TODOs` tool calls (`replay-<turn>-<step>`, kind `other`, status `completed`), each with the same `rawInput.todos` as the live call (probe `todos-load`, CLI `2026.10.22-27dcf5f`, 2026-10-26, one prompt, then a second process loaded the session: 4 calls replayed, 4 live). `rawInput` has no `merge` flag, so a replay cannot tell a full list from a merge: the first call of a replay is the full list in practice, and beam treats it as the replacement and merges the rest by `id`. A second full list in a later turn of the same chat would leave the items of the first one that it does not name (UNVERIFIED).

A subagent can keep the parent's list live (probe `subagent-todos`, CLI `2026.10.22-27dcf5f`, 2026-10-28, `composer-2.5[fast=true]`, one prompt; verified once). The parent wrote three to-dos (`t1` to `t3`), then called `Task` once and told the subagent in the Task prompt to track them with the to-do tool, `merge: true`, with those IDs. The subagent called its to-do tool four times, at 12.1, 21.8, 29.7 and 32.3 s. Each call showed as an `Update TODOs` tool call under the subagent's own session, and the CLI sent a `cursor/update_todos` notification (`merge: true`) in the same 0.1 s. The first notification came 5.5 s after `subagent_spawned`; the parent's own session sent no to-do call while the Task ran. So beam shows the changes live with no code change. The subagent also rewrote the `content` of items (for example `t2` got the text of `t2` and `t3` in one call), and `merge` by `id` takes the new text. The log is `probe-output/subagent-todos.jsonl`.

## Plan mode

One probe run on 2026-10-26 used Plan mode in a temp folder with `composer-2.5[fast=true]`. The prompt asked for a plan and for one question with the question tool. The client answered `cursor/create_plan` with `accepted` and no `planUri`. The log is `probe-output/plan-mode.jsonl`.

| Step | What the CLI did (verified once) |
| --- | --- |
| 1 | `tool_call` with kind `other`, title "Create Plan", later "Create Plan: <name>" |
| 2 | A `plan` session update with the to-do list as plan entries |
| 3 | `cursor/create_plan` with `toolCallId`, `name`, `overview`, `plan` (markdown that starts with `# <name>`), `todos`, `isProject: false` and `phases: []`. The fields match Cursor's docs. |
| 4 | After `accepted`: `tool_call_update` text "Creating plan file...", then "Plan saved to file:///…/.cursor/plans/<name>-<id>.plan.md", then status `completed` |
| 5 | The turn ended with `end_turn`. The agent did not start to implement the plan. |

The CLI sent no `cursor/ask_question`. The agent wrote that the AskQuestion tool was not available. Code reading of the ACP layer found no client capability that enables the tool. The cause is UNVERIFIED. The `ask-question` probe checked this again in all three modes; see "Questions".

beam holds the request until the user clicks Build (`accepted`) or Reject (`rejected`, no reason), or the turn stops (`cancelled`). The CLI maps `rejected` to an error result of the Create Plan tool with the reason, else "User rejected plan", and `cancelled` to "User cancelled" (code reading, CLI `2026.10.22-27dcf5f`). A real run with a held request is UNVERIFIED: the `plan` probe scenario still answers `accepted` at once, and only the fake CLI has run beam's waiting card.

If the client answers `cursor/create_plan` with method-not-found, the CLI saves the plan file itself and reports success to the agent (code reading).

## Questions

`cursor/ask_question` is a blocking request. Cursor's docs define it, and the CLI's ACP layer matches them (code reading, CLI `2026.10.22-27dcf5f`). It has no session ID, so beam gives the card to the chat of the agent process that sent it.

| Part | Format |
| --- | --- |
| Request | `toolCallId`, optional `title`, and `questions`: each has `id`, `prompt`, `options` (`id` and `label`) and optional `allowMultiple` |
| Response | `{ outcome: { outcome: "answered", answers: [{ questionId, selectedOptionIds }] } }`, or `{ outcome: { outcome: "skipped", reason? } }`, or `{ outcome: { outcome: "cancelled" } }` |
| Free text | None. The CLI has an internal option ID `__freeform_other__`, but the answer carries only option IDs, so beam shows no "Other" field. |
| Method-not-found | The CLI asks each question that has options and no `allowMultiple` as a permission prompt, with the options and a "Skip" option (`__ask_question_skip__`). Other questions are rejected as "Client does not support ask_question extension". |
| Subagents | A subagent's question is rejected with "Interactive questions are not supported in ACP subagent mode". |

The tool call itself arrives as a `tool_call` with kind `think` and the title of the request or "Ask Question" (code reading).

The `ask-question` probe (`pnpm probe --only=ask-question`) ran on CLI `2026.10.22-27dcf5f` on 2026-10-26 with a fresh temp `CURSOR_CONFIG_DIR`, `_meta` `subagents` and `parameterizedModelPicker`, and a client that answers every `cursor/ask_question` at once. Each run used a new session in a temp git repository.

| Run | Prompt | Result (verified once) |
| --- | --- | --- |
| Agent mode, `composer-2.5[fast=true]` | Use the AskQuestion tool once for a single-choice question | 0 requests. The agent wrote that the tool was not available. |
| Ask mode, same model | The same | 0 requests, the same answer |
| Plan mode, same model | The same, without a plan | 0 requests, the same answer |
| Agent mode, same model | A question that allows several answers | 0 requests, the same answer |
| Agent mode, same model | "Add a config file, but do not guess its format or its name; ask me first" | 0 requests. The agent read the repository, asked in plain text for the name, the format and the contents, and wrote no file. |
| Agent and Plan mode, `claude-haiku-5-5` | The single-choice prompt | 0 requests, the same answer |
| Agent and Plan mode, `gpt-5.4-mini` | The single-choice prompt | 0 requests. The agent wrote the question as plain text. |

No client capability turns the tool on: the CLI reads only `_meta.subagents` and `_meta.parameterizedModelPicker` from `clientCapabilities` (code reading), and the `x-cursor-*` headers it sets come from its own build and from `clientInfo`. The CLI's built-in feature gate list has a flag `ask_question_all_modes`; what it controls and whether the server uses it for ACP is UNVERIFIED. `--ask-capabilities=<json>` merges more `_meta` keys into the probe's `initialize`, in case a later CLI documents one.

### The ask_user tool

Because the CLI never sends `cursor/ask_question`, beam offers its own question tool through the `mcpServers` of `session/new` and `session/load`: `ask_user`, served over loopback HTTP by the extension host (`src/ask-server.ts`, path `/chat/<chatId>`, bearer token). These facts come from code reading of CLI `2026.10.22-27dcf5f`, 2026-10-27; none of them ran against the real CLI.

| Part | Fact |
| --- | --- |
| Loading | The CLI loads each `mcpServers` entry of `session/new` for that session, with no approval check (the `mcp-approvals.json` check is for the project's `.cursor/mcp.json`). An `http` entry becomes `{url, headers}`. |
| Timeout | A tool call ends after the MCP SDK default of 60 seconds (`r?.timeout ?? 6e4`), and progress does not reset it. So `ask_user` returns at once, tells the agent to end its turn, and the user's click goes in as the next user message. |
| Instructions | The server's `instructions` go to `mcpInstructions` in the request context, but the model does not see them: the CLI lists MCP tools in a dynamic tool catalog with only the namespace and tool names (`beam: ask_user, prism_review`), and the description appears only after a lookup call (seen 2026-11-03 from inside a beam chat). The agent then asked "Should I apply it?" in plain text. So `prompt` adds `ASK_NOTE` (`src/chats.ts`) after each message that is not quiet, a steer or a slash command; the thread and a replay strip it. Whether the note makes the model call the tool is UNVERIFIED. |
| Permission | In `allowlist` mode the CLI asks permission for an MCP call before it runs (`shouldBlockMcp`); in `unrestricted` mode it does not. beam does not auto-allow the prompt yet, because the request's fields (`title`, `kind`, `rawInput`) are UNVERIFIED. |
| Use | Whether the model calls the tool is UNVERIFIED. The `ask-tool` probe scenario (`pnpm probe --only=ask-tool`, one real prompt) checks it and logs the permission request. |

## Modes and slash commands

ACP offers three modes: `agent`, `plan` and `ask` (documented and verified). The `--mode` flag accepts only `plan` and `ask`. The CLI's internal mode list also contains `DEBUG`, `TRIAGE`, `MULTITASK` and `CUSTOM` (code reading), but ACP does not offer them.

After `session/new`, the CLI sends `available_commands_update`. The list holds the CLI's built-in skills and the user's skills, for example `/goal`, `/loop`, `/multi-model-review` and `/split-to-prs`. It contains no `/debug` and no `/multitask` (verified).

In the Cursor IDE, Debug is a mode and Multitask is a `/multitask` command that runs background subagents in parallel. That statement comes from a summary of Cursor's docs and changelog and is UNVERIFIED here.

## Session update kinds seen

| `sessionUpdate` | When |
| --- | --- |
| `available_commands_update` | after `session/new` |
| `user_message_chunk` | during `session/load` only |
| `current_mode_update` | after a mode change with `session/set_config_option`, also after a call that sets the current mode again. The CLI sends it only to the session of the call (verified on CLI `2026.10.22-27dcf5f`). A model change sends no update to any session; `config_option_update` never appeared. |
| `session_info_update` | during the first turn |
| `plan` | before `cursor/create_plan`, in Plan mode |
| `agent_thought_chunk` | reasoning text, in pieces of a few words. A one-line reply without tools had 5 pieces. |
| `agent_message_chunk` | reply text |
| `tool_call`, `tool_call_update` | tool calls |
| `subagent_spawned`, `subagent_state_update` | subagents; not in the ACP v1 schema. The CLI sends both to the parent session. |

## Checks

All checks except the two dry probe rows and the parameterized probe send real prompts. The Development page lists their costs. A probe run with `--model` sets the model, and the CLI saves it. The probe accepts the full string (`composer-2.5[fast=true]`) in both picker modes: in parameterized mode, it selects the plain name, then sets each parameter that the response offers. Run such a probe with `CURSOR_CONFIG_DIR` set to an empty temp folder, so the saved model of the user's own config does not change, and delete the folder afterwards. The `concurrent` scenario refuses to run without it.

| Check | Action | Where to look | Expected | Failure | Meaning |
| --- | --- | --- | --- | --- | --- |
| Dry probe, login | Run `pnpm probe --dry`. | The lines under "initialize" | `cursor_login` in the auth methods, then a "session/new configOptions" section | `session/new` fails with "Authentication required". | The CLI has no saved login. Run `agent login`. |
| Dry probe, config options | The same run | The lines under "session/new configOptions" | A `mode` entry and a `model` entry | One of the two entries is missing. | The CLI changed its config options. Review "Sessions and config options". |
| Rules probe | Run `npx tsx scripts/rules-probe.mts`. | The four result lines | The same results as the table in "Process folder and session folder" | Different results | The CLI changed how it loads rules. Review the process folder rule on the Architecture page. |
| Full probe, shell folder | Run `pnpm probe "--model=composer-2.5[fast=true]"`. | The `rawOutput` line of the `pwd` tool call in the `root-scope` summary | The monorepo root | Another folder | The CLI no longer runs shell commands in the session folder. Review the process folder rule on the Architecture page. |
| Full probe, edit diff | The same run | The edit tool call in the `edit-and-shell` summary | `content: diff(<path>)` | No `diff` in the content | The CLI changed the edit payload. Review the Edit row in "Edits and shell commands". |
| Full probe, subagent | The same run | The `raw update:` lines in the `subagent` summary | A line with `subagent_spawned` | No such line | The CLI no longer sends subagent updates. Review the capability in "Subagents". |
| Full probe, subagent details | The same run | The "subagent summary" of `subagent`, `subagent-parallel` and `subagent-cancel` | `_meta.cursor.toolCallId EQUALS the id of a parent tool call`, `states: completed`, an own `agent_message_chunk` with the answer, own tool calls with `mergeToolCall` output, and "RUN AT THE SAME TIME" in the `subagent-parallel` parallel check. In `subagent-cancel`: `stopReason=cancelled`, `states: cancelled` and the parent Task tool call at `in_progress`. | `does NOT equal`, no own message text, "run one after the other", or a state other than `completed` and `cancelled` | The CLI changed the subagent messages. Review "Subagents". |
| Isolation probe | Create an empty temp folder. Run `CURSOR_CONFIG_DIR=<temp folder> pnpm probe --only=isolation`. It sends no prompt. Delete the folder afterwards. | The sections `(a)` to `(c)` of the output | `per process: true`, `rounds where each process kept its own model: 6 of 6`, `cli-config.json: valid JSON` in every line, and a third process that starts with the last written model | `per process: false`, fewer than 6 rounds, or `UNREADABLE` | The CLI shares the model between processes, or two processes corrupt its config. Review "Several agent processes"; beam's one process for each chat then needs a separate config folder for each process. |
| Concurrent probe | Create an empty temp folder. Run `CURSOR_CONFIG_DIR=<temp folder> pnpm probe "--model=composer-2.5[fast=true]" --only=concurrent`. Delete the folder afterwards. `--parts=model-change,cancel` runs only the two checks that the first run missed (4 prompts). | The sections `(a)` to `(e)` of the output | `both turns running at the same time: true`, `no mixing` with two `true` values, `final modes: A=agent B=ask S0=agent`, every `models after` value equal, A with `stopReason=cancelled` and B with `end_turn`, and `request.sessionId` equal to the session of each request. No line says `NOT the session of the call`. | A `<-- NOT the session of the call` line, `no mixing` with `false`, or different `models after` values | The CLI no longer keeps sessions apart in one process, or the model is no longer shared. Review "Several sessions in one process". |
| Full probe, client calls | The same run | The "client calls (fs/terminal)" line of each scenario | `none` | A method name such as `fs/write_text_file` | The CLI now calls client methods, so the handlers in `src/acp/agent.ts` run. |
| Full probe, schema | The same run | The whole output | No "Error handling notification" log | An "Error handling notification" log with "Invalid params" | The CLI sent a known update kind with fields that do not match the SDK schema. Compare the logged message with `schema/v1/schema.json`. |
| Full probe, new kinds | The same run | The `raw update:` lines | Only `subagent_spawned` and `subagent_state_update` | A `raw update:` line with another kind | The CLI sends a new update kind. Add handling for it. |
| Full probe, plan | Run `pnpm probe "--model=composer-2.5[fast=true]" --only=plan`. | The `extension:` lines and the tool calls in the `plan` summary | An `extension: cursor/create_plan` line with `name`, `plan` and `todos`, and a tool call `[other] Create Plan: <name> -> completed` | No `cursor/create_plan` line | The CLI no longer sends `cursor/create_plan` in Plan mode, or the mode change failed. Review "Plan mode". |
| Full probe, edit review | Run `pnpm probe "--model=composer-2.5[fast=true]" --only=edit-review`. | The `path arrivals` and `review changes` lines of the `edit-review` summary | Each arrival line says `original contents`, or `missing, as expected for a new file` for `new.txt`. The review lists `notes.txt` and `local.env` as modified, `new.txt` as added and `old.txt` as deleted, all with `revertible=true` and the original text as `before`. | An arrival line with `ALREADY CHANGED`, or a missing file in the review | `ALREADY CHANGED` means the CLI writes before it sends the path, so the copy for files outside the snapshot is not reliable. A missing file means the tool call kinds or the `locations` changed. Review "Edits and shell commands". |
| Full probe, history | Run `pnpm probe "--model=composer-2.5[fast=true]" --only=history`. | The `history-load` section | The `session/list` line shows the session with a title, the `user messages:` line has the prompt, the tool calls have `` [execute] `ls` -> completed ``, and the final text is `beam-history` | `this session: missing`, or no `user messages:` line | The CLI changed where it stores sessions, how it filters the list, or how it replays a chat. Review "Chat history". |
| Full probe, context | Run `pnpm probe "--model=composer-2.5[fast=true]" --only=context`. | The `context` and `context-load` sections | `prompt blocks:` lists a text block that ends with `@red.png @data.bin`, three `resource_link` entries, one `image(image/png)` and two `resource` entries. `tool calls:` is empty. The final text has `PERIWINKLE-4`, `unknown` for `outside.txt`, red, `docs`, `TANGERINE-7` and `OBSIDIAN-3`. `split files:` lists `notes.txt`, `docs` and the outside file. `split resources:` lists `<repo>/main.ts#L3-L4` and `beam:problems`. | `PERIWINKLE-4`, `TANGERINE-7` or `OBSIDIAN-3` is missing, the final text has `SAFFRON-9`, or `split files: none` or `split resources: none` | A missing `PERIWINKLE-4` means the CLI no longer inlines `resource_link` files. A missing `TANGERINE-7` or `OBSIDIAN-3` means the CLI no longer reads embedded resources, so text attachments do not reach the agent. `SAFFRON-9` without a tool call means the CLI inlines files outside the project root. `none` means the CLI changed the stored format, so a replayed chat shows the attached text and no chips. Review "Prompt content". |
| Parameterized probe | Create an empty temp folder. Run `CURSOR_CONFIG_DIR=<temp folder> pnpm probe --only=parameterized`. It sends no prompt. Delete the folder afterwards. | The sections "all options after selecting each of three models" and "the effort of model A comes back?" | `effort` with the category `thought_level` for `claude-opus-5-5`, `reasoning` for `gpt-5.6-sol`, only `fast` for `composer-2.5`, `effort=high` again after the model round trip, and 0 `config_option_update` notifications | Another option ID or category, the effort back at its default, or any notification | The CLI changed the parameterized model picker. Review "Model picker modes". |
| Effort probe | Create an empty temp folder. Run `CURSOR_CONFIG_DIR=<temp folder> pnpm probe --only=effort --effort-model=gpt-5.4-nano`. It sends one real prompt. Delete the folder afterwards. | The lines after "effort" and the `session/load` options | `reasoning=none` set, the reply `391`, no `agent_thought_chunk`, and `reasoning=none` in the `session/load` options | Another reply or `reasoning` back at `medium` after the load | The effort handling changed, or the model answers differently. Review "Model picker modes". The probe cannot show that the effort changes the run. |
| Permission prompts | Create an empty temp folder. Run `CURSOR_CONFIG_DIR=<temp folder> pnpm probe "--model=composer-2.5[fast=true]" --only=edit-and-shell`, then delete the temp folder. The CLI writes a default config there, with approval mode `allowlist` (verified on CLI `2026.10.22-27dcf5f`). | The `permission:` lines | One line for each shell command, with `session: main` and the options `allow-once/allow-always/reject-once` | No `permission:` lines | The CLI did not use the temp config. Check the folder path. |

## Related

- [Architecture](architecture.md): how beam uses these facts.
- [Known gaps](known-gaps.md): the gaps that come from this behavior.
- [Development](development.md): commands, costs and side effects of the probes.
- [Cursor CLI ACP docs](https://cursor.com/docs/cli/acp): the official contract.
- [ACP specification](https://agentclientprotocol.com): the protocol itself.
- [Documentation index](index.md): glossary and editing rules.
