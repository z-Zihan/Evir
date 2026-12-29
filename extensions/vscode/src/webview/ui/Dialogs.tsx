/**
 * The three dialogs (provider profiles, conversation history, settings). They stay native
 * <dialog> elements — VS Code users expect the modal focus trap, and the QA harness relies on the
 * ids — but their contents are React so the forms share the shadcn primitives with the rest.
 */
import type { ComponentProps } from "react";

import { ProviderDialog } from "./ProviderDialog";

export { openDialog } from "./DialogShell";
export { ProviderDialog };
export { SessionsDialog } from "./SessionsDialog";
export { SettingsDialog } from "./SettingsDialog";
export type DialogProps = ComponentProps<typeof ProviderDialog>;
