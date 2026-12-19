# Changelog

## 0.12.5

A fix for the unsaved-changes check added in 0.12.4 (#97): it now recognises the file under any spelling of its path.

### Fixes

- **The unsaved-changes check missed other spellings of the same path**: the 0.12.4 check that refuses agent writes to a file with unsaved changes in the editor compared paths as exact strings, so the same file spelled differently got past it — the tool reported success, the disk and the editor diverged, and the next save conflicted again. Reproduced in the real VS Code host with five spellings: different file-name letter case on the tool side and on the editor side, different letter case of a directory inside the workspace, the tool writing through a symlinked directory, and the editor having opened the file through a symlink. Paths are now compared in canonical form — the `realpath` of the file if it exists, otherwise the `realpath` of its nearest existing parent plus the remaining name, case-folded on macOS and Windows — and all five are refused.
- **Conservative on failure**: a target path that cannot be canonicalised is refused with a clear error; a document with unsaved changes that cannot be canonicalised blocks the write only when its file name matches the target's.
- **Known trade-off**: on a case-_sensitive_ macOS volume, a write to `a.ts` is refused while `A.ts` has unsaved changes — a false refusal, never a divergence.

### QA

- Unit tests: `vscode-storage-adapter.test.ts` — 11 new cases: letter case on macOS, Windows and Linux, symlinks, a file that does not exist yet, `realpath` failures, and no `realpath` call when no document has unsaved changes.
- Real VS Code host test (`test/host`): a new regression case for the five path spellings, each refused with the disk untouched.

## 0.12.4

A fix for agent writes to files with unsaved changes in the editor (#95).

### Fixes

- **Agent writes clobbered unsaved editor changes**: when the target file was open in an editor with unsaved changes, `apply_patch` and `write_file` reported success and wrote the disk, but the editor kept the user's text — the disk had the agent's version and the editor the user's, so the next save failed with "file has been modified": Overwrite dropped the agent's change, Revert dropped the user's. These writes now leave the disk untouched and report to the model "<file> has unsaved changes in the editor. Save or revert them, then retry."
- **Snapshots**: `create_snapshot` and `restore_snapshot` refuse the same way for such a file, so a later restore can no longer overwrite edits the user has since saved.
- Files open with no unsaved changes, and files that are not open, behave as before.

### QA

- Unit tests: `vscode-storage-adapter.test.ts` — 8 new cases: a dirty document, a dirty document in a non-active tab, a clean open document, a file that is not open (or other dirty documents), saving and retrying, snapshots, and the shared `apply_patch` / `write_file` bridge reporting the refusal to the model.
- Real VS Code host test (`test/host`): a dirty document makes `apply_patch` and `write_file` refuse and leave the disk and the user's unsaved text untouched; after saving, the same call succeeds and the editor reloads the file from disk.

## 0.12.3

A fix for `apply_patch` (#93): patched files are now written to disk, plus diagnostics for the real-model "fix a bug" self-test.

### Fixes

- **Patched files never reached the disk**: when the model edited a file with `apply_patch`, the tool reported success but only changed VS Code's in-memory document (shown as unsaved); the file on disk was unchanged, so running the tests, git and reading the file again all saw the old content. The patched file is now written straight to disk, the same as a whole-file write; an editor that has the file open with no unsaved changes reloads it automatically.

### QA

- Unit tests: `vscode-storage-adapter.test.ts` — the vscode mock's `applyEdit` now behaves like the real one (dirty document, no disk write); new cases for the bytes on disk, CRLF files, and the shared `apply_patch` / `write_file` bridge (a non-matching patch, missing/extra arguments and a CRLF/LF mismatch reach the model as errors and leave the file intact). `selftest-fix-diagnostics.test.ts` covers the failure classifier, call pairing, summaries, diff, redaction and the recorder.
- `selftest-real.mjs` (real VS Code + real model): the "Agent fixes a bug" scenario now prints failure diagnostics — the file diff, the tool calls and what they returned, and the reason for the verdict — and allows at most one visible retry, only when the model's behaviour is at fault (the summary line says `[retries=N]`). A write tool that reports success while the disk is unchanged is classified as a product defect and is never retried.
- Real VS Code host test (`test/host`): `apply_patch` on a closed file, on a file open in an editor, a CRLF mismatch, and `write_file`, each read back from disk with `node:fs`.

## 0.12.2

A fix for **Save as new** in the model dialog (#91), plus real-host checks for the dialog's remaining entry points.

### Fixes

- **Save as new dropped the saved key**: the key field says to leave it blank to keep the saved key, but **Save as new** with a blank key field created the new profile without a key — and, being just saved, it became the active profile, so **Test connection** and every send failed with "Configure a provider before sending a message". The new profile now keeps the key already saved for the profile it was copied from. A key typed into the field still wins, and an existing profile's key is never overwritten this way.

### QA

- Unit tests: `storage.test.ts` covers the source profile travelling with the configure message, a blank key field giving the copy the source's key, and a typed key winning without touching an existing profile's key.
- `selftest-real.mjs` (real VS Code + real model): new checks for the dialog's remaining entry points — ✕ and Esc discard an unsaved edit (reopening shows the stored profile); **Save as new** creates a separate profile with the form's values, keeps the saved key (**Test connection** passes with the key field blank) and leaves the original unchanged; editing a non-active profile from the profile list and cancelling leaves its stored values; the copy is then deleted and the original restored as the active profile — 49 → 57 checks.

## 0.12.1

A fix for the model dialog (#89), found by the real-host self-test.

### Fixes

- **Model dialog reopened with a cancelled draft**: opening the dialog from the header's **Configure** link or the model picker's **Manage…** only showed it again, so after Cancel / ✕ / Esc the next open still showed the unsaved values as if they were stored — and the abandoned edit was written along with the next Save. Both entry points now go through the same path as the host, which reloads the form from the stored active profile, and after a save the host sends the new state before closing the dialog, so reopening right away shows what was just saved.

### QA

- Unit tests: `provider-config-open.test.ts` covers the UI entry points dispatching the reload path for the active profile and the state-before-notice order after a save.
- `selftest-real.mjs` (real VS Code + real model): new idle-timeout scenario — an invalid value ("4") shows the inline error, blocks Save and **Test connection**, and is not stored after Cancel + reopen; a valid value saves and round-trips; the original value is then restored and the whole form compared with its starting state — 41 → 49 checks.

## 0.12.0

Per-profile idle timeout (#85), a local-date fix for the Markdown export, and slash commands covered end to end in the real-model self-test (#86).

### Per-profile idle timeout

Each model profile has an optional **Idle timeout (seconds)** field in the model dialog: the longest wait between two streamed events before the call is aborted. Whole numbers from **5 to 600**; leave it blank for the default of **30 seconds**, so profiles saved before this release behave exactly as before. Raise it for local models that are slow to cold-start. An invalid value blocks Save with a hint. The value is stored with the rest of the profile in global state; the API key stays in SecretStorage. English and Chinese strings.

### Fixes

- **Export date in UTC** (since 0.10.0): the Markdown export's heading (`# <title> — YYYY-MM-DD`) and the suggested file name took the date from the UTC timestamp, so in 0.11.0 exporting between 00:00 and 08:00 in UTC+8 wrote yesterday's date. The date is now formatted in local time. The full timestamps in the metadata line and the footer stay ISO/UTC (they carry the `Z`).

### QA

- Unit tests: idle-timeout parsing and range (`idle-timeout.test.ts`), the provider client's per-profile idle abort, profile storage of the new field, and a local-date regression test for the export pinned to Asia/Shanghai and America/Los_Angeles.
- `selftest-real.mjs` (real VS Code + real model): new slash-command scenario, run end to end — `/plan` and `/agent` switch the mode without sending, `/plan <text>` is sent as a normal message, `/export` writes the file through the save dialog with today's local date, `/new` opens an empty draft, clicking `/help` runs it, and `/plan` without tool calling explains why it is unavailable — 41/41 in English, Chinese and light theme.

## 0.11.0

Token usage (#80) and slash commands in the composer (#82), plus two lifecycle fixes in the view provider.

### Token usage

Evir counts the tokens each provider reports per model call and shows them in three places: a **status line under the composer** for the active conversation (total, input and output), a **per-row total** in the conversation history, and the **all-time total** on the settings page. **`Evir: Reset Usage Statistics`** (`evir.resetUsage`, also a button in settings) clears the counters after a confirmation; conversations are kept.

- Every call is counted: Ask's single call, each Agent step, sub-agent calls, and calls that ended in an error. Calls without provider-reported usage are not counted — nothing is estimated.
- Only counts are stored, locally and versioned: per-conversation totals in workspace state, the all-time total in global state. Corrupt or other-version data is set aside under `<key>.raw` and counting restarts at zero. Deleting a conversation drops its entry.
- Anthropic: input and cache tokens from `message_start` are now merged with output tokens from `message_delta` (previously only output tokens were reported).

### Slash commands

Typing `/` as the whole first word of the composer opens a command menu, filtered by prefix: **`/new`**, **`/export`**, **`/plan`**, **`/agent`**, **`/help`**. Up/Down select, Enter/Tab run, Esc closes (the menu reopens once the draft changes), click runs; the IME-confirm Enter is ignored. A command only runs when it is the entire input, so `/plan look at this` and an unknown `/foo` are sent as normal messages. Commands reuse the existing paths (new conversation, export, mode switch — Agent consent still happens on the first send); when Plan, Agent or export is unavailable the command shows the same reason as the disabled button. English and Chinese strings.

### Fixes

- **Skill store registered twice** (#81, since 0.9.0): the view provider created and subscribed two skill stores, so every workspace-folder change reloaded skills twice. One store now, and its listener is removed on dispose.
- **MCP listener not unsubscribed**: disposing the view provider left its MCP change listener attached, so the "stopping" / "disconnected" events of the shutdown re-sent state during and after teardown. The listener is now removed on dispose, and the MCP manager clears its listeners when disposed.

### QA

- Unit tests: usage parsing and store (`usage.test.ts`, `usage-store.test.ts`, `usage-ui.test.ts`), Anthropic usage merging, slash parsing / filtering / keys (`slash-commands.test.ts`) and the host `/help` handler, regression tests for both fixes.
- `selftest-real.mjs` (real VS Code + real model, OpenAI-compatible endpoint): new check that the usage status line shows a non-zero token count after a real reply — 30/30 in English, Chinese and light theme.
- `visual-qa.mjs`: slash menu block and screenshot; the conversation step now presses the configured send key, so the `mod+enter` suite runs to the end.

## 0.10.0

Conversation export (#78): any conversation can be saved as a Markdown file — handy for sharing a session, attaching it to an issue, or keeping notes outside VS Code.

### Export as Markdown

Three entry points: the **export button** in the chat toolbar (between rename and delete; disabled on a draft or an empty conversation), an **export button on every row** of the conversation history, and the command **`Evir: Export Conversation as Markdown`** (`evir.exportConversation`, exports the active conversation). A save dialog picks the target (defaults to the workspace root, `.md` filter); the file is written locally only — nothing leaves the machine. A toast confirms the path and offers **Open file**; write failures show an error, and an empty conversation says there is nothing to export. English and Chinese strings.

### Format

Same layout as the desktop exporter:

- `# <title> — YYYY-MM-DD`, then a `>` metadata line: mode · model (profile name + model id) · created · updated · message count.
- One `## User` / `## Assistant` section per message. Bodies are kept **verbatim** (not escaped like the desktop does), so code blocks and the model's own Markdown survive; CRLF is normalised.
- Stored tool messages collapse to a single line, `> Tool call \`name\` — <summary>` (≤ 120 chars), so a long tool output never floods the file.
- Footer `---` + `*Exported from Evir on <ISO time>*`.
- File name `<title>-<YYYY-MM-DD>.md`: Windows-reserved and control characters become `-`, max 60 characters, falls back when the title is empty.

### QA

- `test/markdown-export.test.ts` (9 cases): full-format snapshot, empty conversation and title, tool-call collapsing and truncation, 50k-character content with code blocks, empty bodies, file-name sanitising / fallback / truncation.
- `visual-qa.mjs`: toolbar icon in place, no horizontal overflow on a narrow sidebar.

## 0.9.0 — parity with the desktop's feature set

子涵: "别人家的产品可以设置的东西很多，至少把 Evir 项目上带的功能都加上". Research notes: `evir-vscode/调研-Evir扩展功能对齐-20261202.md` (in the Evir repo under `extensions/vscode/docs/`). Every feature below reuses the desktop's core code where it exists.

### Plan mode

Ask · **Plan** · Agent. Plan gives the model read-only tools only (`read_file`, `list_directory`, `search_files`, `git_status`, `git_diff`, `file_stat`) and asks for a concrete plan — it cannot modify files, so nothing needs approval. Same tool profile as the desktop's plan mode. The Agent hint now also tells the model to use tools instead of claiming it cannot (desktop wording).

### Auto-approve matrix (Settings → Conversation)

Per-action switches instead of the old three coarse levels — the model Cline uses: **Edit files**, **Run safe commands** (the shared risk classifier's L1: `npm test`, `git status`, `ls`…), **Run every command** (L3/L4 — `npm publish`, `sudo`, `rm -rf`; dangerous). Reads never ask. Anything not covered still shows the approval card; the composer's permission select remains as a quick preset. Settings: `evir.autoApprove.edits` / `.safeCommands` / `.allCommands`.

### Rules (Settings → Conversation)

Standing instructions for the agent: `<workspace>/.evir/rules.md` (project, commit it) and `evir.rules` (global). Appended to the system instruction under "Project rules", after the built-in instructions. Like Continue's `rules` / Cline's `.clinerules`.

### Skills (Settings → Skills)

The Evir repo's 35 builtin skills (`skills/builtin/*` — systematic-debugging, test-driven-development, code-review, release-planning…) ship inside the vsix. Each has triggers; the desktop's `routeSkill` matches them against the message and the matched SKILL.md text (max 3) is appended to the system instruction. Toggle per skill; disabled skills are never routed. Project skills in `<workspace>/.evir/skills/<id>/SKILL.md` and user skills in `~/.evir/skills/` (front-matter `name` / `description` / `triggers`), both override builtin ids.

### MCP servers (Settings → MCP)

Add stdio servers (command, args, cwd) or streamable-http servers (url, headers). List shows state and tool count; connect / disconnect / enable / edit / remove. Servers start lazily on the first Agent run; their tools join the runner as `execute` (stdio) / `write` (http) risk, so the same approval policy applies. New Node stdio transport implements the shared `McpTransport` contract (JSON-RPC over newline-delimited stdio, process group kill). The shared `McpClient`, `createDefinition` and `HttpMcpTransport` are reused as-is (`HttpMcpServer.headers` / `StdioMcpServer.env` added as optional plain fields for hosts without a keychain).

### Settings

Five tabs now: Conversation (mode, language, send key, step limit, activity, **Rules**, **Auto approve**) · **Skills** · **MCP** · Feedback · About. Tabs scroll horizontally on narrow sidebars.

### QA

- `scripts/qa-parity.mjs` (real GLM, real VS Code, 18 checks): Plan is read-only and produces a plan without a card; `.evir/rules.md` reaches the model (a codename only the rules know); auto-approve edits writes without a card while commands still ask; a builtin skill shapes the answer when enabled; a local stdio MCP server (fixture `scripts/fixtures/mcp-echo/`) connects, lists 2 tools, the agent calls `echo`, the result reaches the model behind the approval card.
- `selftest-real.mjs` 29 checks × en / zh / light, `visual-qa.mjs` ×3, `qa-shared-tools.mjs` — all green (zh parity 18/19 once: the model answered without using any tool — behaviour, not the extension).
- Both real-model harnesses now exit with a logged `FATAL` line instead of dying silently when the VS Code window is closed under them.

## 0.8.2

Found by driving the extension end to end against a real model (GLM-5.3) in a real VS Code — `scripts/selftest-real.mjs`, 29 checks × English / Chinese / light theme.

- **Stopped runs said "Error: Request cancelled".** The provider's cancellation error was written into the transcript. A stopped turn now keeps what was shown and the host says "Stopped."
- **Draft state leaked the previous conversation id.** `postMessage` drops `undefined`, so after "New conversation" the header still held the previous id — rename stayed enabled and a click could have acted on the wrong conversation. The webview now clears it explicitly.
- **Renaming threw a DOM error** (Enter → remove input → blur → remove again). Guarded.
- **"Explain / analyse" turned into edits.** GLM fixed the bug it noticed while merely asked what the project does. The system instruction now forbids modifying files unless the user asked for a change; the approval card still backs it.
- **English "Not finished…" appended to Chinese answers.** The caveat is the host's localized notice now; the reply stays the model's words.
- Connection test notice had no element id; `#status` now exists with `role=status`.

## 0.8.1

Fixes from 子涵's first real session (七条反馈):

- **Agent did nothing on GLM models.** GLM's OpenAI-compatible endpoint emits tool calls as text — `<tool_call>list_dir
{"path":"."}</tool_call>` — instead of `tool_calls`, so the extension showed raw tags and never ran the tool. The shared chat adapter now scans the text stream and turns those into real tool calls (chunk-boundary safe, unclosed/malformed calls are shown as text and never executed). `tool_choice: "auto"` is sent alongside `tools`. Desktop benefits too.
- **Running state is visible.** A `⟳ Running · Evir is working. Stop to interrupt.` line sits above the composer while a run is active (the Stop button alone was not obvious).
- **Tool calls render as cards** (`done · read_file`) instead of leaking as text — a consequence of the first fix.
- **Empty conversations are no longer a thing.** "New conversation" is a draft: nothing is saved until the first message, so the history list stops filling with blank entries. Delete / rename are disabled on a draft. Leftover empty entries from older builds are cleaned up on load. Mode and permission picked on a draft are kept and applied to the first message.
- **Composer is not resizable** (VS Code gave the textarea a drag handle); it grows with content up to 10 lines and keeps the editor's spacing.
- **Settings has tabs**: Conversation (the former options), Feedback, About (version, Marketplace, repository, desktop app).
- Tightened spacing in the composer (warning line, toolbar, send area).

## 0.8.0

- **The extension now runs Evir's shared tool set** instead of its own copy. `read_file` / `write_file` / `apply_patch` / `search_files` / `run_command` / `git_status` / `git_diff` / snapshots are the same `LOCAL_FILE_TOOLS` + `ToolExecutor` the desktop ships, on a new `WorkspaceStoragePort` implemented for VS Code (`extensions/vscode/src/vscode-storage-adapter.ts`). That brings the desktop's command risk classifier (publishing / sudo / inline code → always asks), search rules, snapshot seal/restore semantics and path guards into the extension for free, and future desktop tool improvements land here automatically.
- Fixed: the streaming row never cleared after a run (0.5.0 regression) and the composer stayed locked until the next state push.
- Dev: `scripts/qa-shared-tools.mjs` drives a real VS Code run against a local mock model and asserts the shared `read_file` actually read the file.

## 0.7.1

- No extension changes. This release exercises the new publish pipeline: the packaged `.vsix` is now attached to a GitHub Release (`vscode-v0.7.1`) alongside the Marketplace listing.

## 0.7.0

- **Sub-agents.** In Agent mode the model can delegate a bounded task with the `agent` tool — `explorer` for read-only investigation across files, `general` for work that may edit or run commands. The child runs with its **own conversation** (it never sees the parent's history), a tool set that is a subset of the parent's, and the **parent's approval gate** (every write/command inside the child still asks). Its report comes back as framed model output ("not a message from the user", every line indented so a forged frame line is visible), truncated to 4k chars. Hard limits: depth 1 (a child never gets the `agent` tool), 8 steps, no nesting. Delegations show as their own cards in the transcript. Modelled on ZCode's `Agent` tool (zai-org/ZCode, Apache-2.0).

## 0.6.0

- **Assistant replies render as Markdown** (headings, lists, tables, blockquotes, fenced code with a language label and copy button, inline code). Links open in the browser through the host — the webview never navigates itself.
- **Attachments show as chips.** Files added with 📎 or "Add File to Chat" appear as removable chips above the composer instead of `@path` text pasted into the input; they are prefixed to the message on send.
- **Provider idle timeout.** A model that never answers (or stops mid-stream for 30 s) now ends the turn with "Provider stopped responding" instead of leaving the composer locked until Stop.

## 0.5.0

- **The transcript now looks like the desktop app**, on the same components: assistant turns get the Evir role rail (avatar mark + "thinking" indicator while streaming), user turns are right-aligned capsules, tool calls are collapsible cards with status badges (running / awaiting approval / done / failed), approvals are alert-style cards. The empty state follows the desktop's `ChatEmptyState` (eyebrow, title, icon suggestion cards). All from the repo's `ai-elements` / shadcn layer — no element-level CSS.
- Streaming: the live reply renders in the transcript as it arrives; the settled reply replaces it when the run ends.

## 0.4.1

- **Every control in the webview is now a shared component** — the hand-rolled `<button>`/`<input>`/`<select>` elements left over from the 0.4.0 migration are replaced by the desktop's `Button`, `Input`, `Textarea`, `Label`, `Checkbox`, `Badge` (through a small `primitives.tsx` layer: `IconButton`, `SendButton`, `Select`, `SelectInline`, `Field`). No element-level class lists in the views any more.
- Accessibility: checkboxes carry an accessible name (Base UI renders a hidden input + a visible control; the label was only linked to the hidden one).

## 0.4.0

- **The webview is now a React app built on the desktop's shadcn components** (React 19 + Tailwind 4 + Base UI, already in the repo — zero new runtime dependencies). Every colour, radius and font comes from VS Code's theme variables through one token layer, so light/dark/high-contrast themes and custom themes apply without any theme detection code. Bundle: ~250 KB JS + 45 KB CSS, fully inlined behind the CSP nonce.
- Approval cards now clear as soon as you answer them; the composer keeps its send/stop slots stable while a run is in progress.

## 0.3.3

- **Composer fixed.** The send button sat flush against the card edge and, with longer localized labels, overflowed it. Controls now wrap onto two rows like Cline / Codex sidebars (actions + round send button on the first, model picker on its own line); the send button keeps breathing room inside the card.
- **Permission control in the composer** (Agent mode): **Ask every time** (default — writes and commands ask), **Auto-edit files** (file writes go through, commands still ask), **Read only** (writes and commands are refused; the run ends _incomplete_ with the reason). Per conversation, like the mode.
- **Attach files** with the paperclip button: pick workspace files and they are referenced as `@path` in the message (Agent reads them on demand).

## 0.3.2

- **Cleaner view, aligned with how Cline / Continue / VS Code's own chat are laid out.** The header is one quiet line (conversation name + actions); mode switch and model picker moved into the composer's bottom toolbar; the empty state is centred with prompt chips; icons are proper Codicon-style SVGs instead of emoji; the composer is a single rounded card that highlights on focus.
- **Add to Evir from anywhere** — right-click a selection in the editor (**Add Selection to Chat**: `path:line` + snippet), or a file in the editor title bar / Explorer (**Add File to Chat**: `@path`, root-qualified in multi-root workspaces) to put a reference into the composer without sending. `Cmd/Ctrl+Shift+Y` focuses the composer.
- **Enter sends by default** (Shift+Enter for a newline, ⌘/Ctrl+Enter always sends); `evir.sendKey: "mod+enter"` keeps the old behaviour. The Enter that confirms an IME candidate never sends — Chinese/Japanese input no longer submits half a sentence.
- QA script can use the installed VS Code (`EVIR_QA_CODE`) instead of the pinned 300 MB test build.

## 0.3.1

- **Stops the whole process tree.** Stopping a command now signals its process group and escalates to SIGKILL after a 2-second grace period, so test runners and dev servers the command spawned do not keep running (ports stay free, files are released).
- **A refused or failed tool call is never a clean finish.** When a write is denied or a command fails and the model still says "done", the run ends as _incomplete_ with the failed call named; only a successful retry of the same call clears it.
- **Rollback snapshots are per workspace and verified.** Each workspace keeps its own copy of the pre-change file and the record carries its hash; a revert refuses to write a snapshot that is missing, belongs to another workspace, or comes from an older version without a verified copy (the diff stays available).

## 0.3.0

- **Conversations**: multiple conversations side by side with a history list — new / switch / rename / delete from the session bar under the toolbar or **Evir: History**; each conversation remembers its mode and model profile; the previous one is kept instead of being cleared. Legacy single conversation migrates automatically.
- **Agent is the default mode**: the model decides when to read or edit files (writes and commands still need approval); it falls back to Ask with a visible reason when the workspace is not trusted/local or the model is not tool-capable. Ask stays available as the explicit no-file-access mode; both buttons explain themselves on hover.
- **Project-access consent**: the first Agent message in a workspace asks once whether the model may read that folder and send content to the configured endpoint (asked again when the endpoint changes). Declining keeps Ask; nothing is read or sent until you allow it.
- **Conversations are isolated while streaming**: switching or starting a conversation during a run no longer mixes messages, history, or model profiles between them; a late reply for a deleted conversation is discarded; two views cannot start parallel runs.
- Commands: **Evir: History**, **Evir: Rename Conversation**, **Evir: Delete Conversation**.

## 0.2.0

- **Multiple model profiles**: keep several models (e.g. fast / deep / local), switch from the toolbar or **Evir: Select Model**, edit or delete them in **Evir: Manage Models**; the legacy single configuration migrates automatically.
- **Reasoning effort & temperature** per profile (off / low / medium / high), mapped to OpenAI `reasoning_effort`, Responses `reasoning.effort`, Anthropic `thinking`, Gemini `thinkingConfig` and Ollama `think`.
- **Settings dialog** (⚙, now a proper button): default mode, language, send shortcut (⌘/Ctrl+Enter or Enter), Agent step limit, tool activity visibility, and a **Feedback** box that files a GitHub issue (prefilled in the browser, or directly with a token).
- **Composer stays fixed** at the bottom of the view even with long conversations (the page used to grow and push the input off-screen); always-visible Send / Stop buttons and a mode-aware placeholder.
- **Profiles are never lost silently**: stored data is versioned and the raw blob is kept; if it ever fails validation the view shows the error with a reset button instead of pretending nothing is configured.
- Core provider adapters accept optional `reasoningEffort` / `temperature` (no behaviour change for the desktop app).

## 0.1.2

- The provider dialog can be dismissed: close button, Cancel always closes, and it no longer re-opens by itself (the empty state gets a "Configure provider" button).
- "Test connection" validates the form first; a missing model ID now shows a plain message instead of "The extension rejected an invalid UI message".
- New setting `evir.language` (`auto` / `en` / `zh`): interface language for the view and messages.
- New commands: **Evir: Open in Editor Tab** (same conversation in an editor tab) and **Evir: Move View…** (VS Code's picker for Side Bar / Secondary Side Bar / Panel).

## 0.1.1

- Marketplace icon: transparent rounded corners instead of white corners.

## 0.1.0

- Added BYOM Provider configuration backed by VS Code SecretStorage.
- Added streaming Ask with cancellation and local conversation persistence.
- Added trusted-workspace Agent tools for files, search, Git, and commands.
- Added per-call approval for writes and execution.
- Added last-write Diff and rollback commands.
