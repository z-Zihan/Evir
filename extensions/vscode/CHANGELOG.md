# Changelog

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
