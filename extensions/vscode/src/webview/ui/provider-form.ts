import { parseIdleTimeoutInput } from "../../idle-timeout";
import type { ProviderConfig, ProviderDraft } from "../../types";

export interface ProviderForm {
  id?: string | undefined;
  name: string;
  protocolId: ProviderConfig["protocolId"];
  baseUrl: string;
  modelId: string;
  reasoningEffort: "off" | "low" | "medium" | "high";
  temperature: string;
  /** Raw text of the idle-timeout field; "" = default. */
  idleTimeout: string;
  toolCalling: boolean;
}

export function formFrom(profile: ProviderConfig | undefined): ProviderForm {
  return {
    id: profile?.id,
    name: profile?.name ?? "",
    protocolId: profile?.protocolId ?? "openai-compatible-chat",
    baseUrl: profile?.baseUrl ?? "https://api.openai.com/v1",
    modelId: profile?.modelId ?? "",
    reasoningEffort: profile?.reasoningEffort ?? "off",
    temperature: profile?.temperature !== undefined ? String(profile.temperature) : "",
    idleTimeout:
      profile?.idleTimeoutSeconds !== undefined ? String(profile.idleTimeoutSeconds) : "",
    toolCalling: Boolean(profile?.toolCalling),
  };
}

export function draftFrom(form: ProviderForm, saveAsNew: boolean): ProviderDraft {
  const id = saveAsNew ? undefined : form.id;
  const temperature = Number(form.temperature);
  // The field blocks submission while invalid, so only a valid value (or blank) reaches here.
  const idle = parseIdleTimeoutInput(form.idleTimeout);
  return {
    ...(id ? { id } : {}),
    name: form.name.trim() || form.modelId.trim() || "Model",
    protocolId: form.protocolId,
    baseUrl: form.baseUrl,
    modelId: form.modelId,
    reasoningEffort: form.reasoningEffort,
    ...(form.temperature !== "" && !Number.isNaN(temperature) ? { temperature } : {}),
    ...(idle.ok && idle.value !== undefined ? { idleTimeoutSeconds: idle.value } : {}),
    toolCalling: form.toolCalling,
  };
}
