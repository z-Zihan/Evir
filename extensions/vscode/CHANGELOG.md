# Changelog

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
