import type { Strings } from "../../localization";
import type { State } from "../host";
import type { Attachment } from "./chat-types";

type Workspace = Pick<State, "workspaceName" | "workspaceTrusted" | "workspaceLocal" | "config">;

/** The same reason is shown for the mode buttons and slash commands. */
export function agentDisclosure(state: Workspace, labels: Strings): string {
  if (!state.workspaceName) return labels.noWorkspace;
  if (!state.workspaceTrusted) return labels.untrustedWorkspace;
  if (!state.workspaceLocal) return labels.remoteWorkspace;
  if (!state.config?.toolCalling) return labels.noTools;
  return "";
}

export function composeMessage(
  attachments: readonly Pick<Attachment, "text">[],
  draft: string,
): string {
  const prefix = attachments.map((item) => item.text.trim()).join("\n");
  return [prefix, draft.trim()].filter(Boolean).join("\n\n");
}

export function insertDraftText(previous: string, text: string): string {
  return (previous.trim() ? `${previous}\n` : "") + text;
}
