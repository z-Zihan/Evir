import type { Strings } from "./localization";
import type { WebviewMessage } from "./types";

export type ProfileMessage = Extract<
  WebviewMessage,
  { type: "configure" | "select-profile" | "delete-profile" | "reset-profiles" | "edit-profile" }
>;

export type SettingsMessage =
  | ProfileMessage
  | Extract<
      WebviewMessage,
      {
        type:
          | "test-provider"
          | "update-setting"
          | "feedback"
          | "feedback-token"
          | "skill-toggle"
          | "mcp-save"
          | "mcp-connect"
          | "mcp-disconnect";
      }
    >;

/** A missing model ID is the common case when testing or saving an empty form. */
export function invalidMessageText(raw: unknown, text: Strings): string {
  const candidate = raw as { type?: unknown; config?: { modelId?: unknown } } | null;
  if (candidate?.type === "open-link") return text.invalidLink;
  const modelId =
    typeof candidate?.config?.modelId === "string" ? candidate.config.modelId.trim() : "";
  if ((candidate?.type === "configure" || candidate?.type === "test-provider") && !modelId) {
    return text.missingModel;
  }
  return text.invalidMessage;
}

export function settingValue(
  message: Extract<WebviewMessage, { type: "update-setting" }>,
): string | number | boolean {
  return message.key === "evir.agent.maxSteps"
    ? Math.min(50, Math.max(1, Math.round(Number(message.value) || 10)))
    : message.value;
}
