import * as vscode from "vscode";
import { strings, type Strings } from "./localization";
import type { ProviderClient } from "./provider-client";
import type { ProviderStore } from "./provider-store";
import type { ProviderDraft } from "./types";
import type { ProfileMessage } from "./view-message-input";
import type { ViewOutput } from "./view-state";

/** QuickPick to switch the active model profile from the command palette. */
export async function selectProfile(
  providerStore: ProviderStore,
  openConfiguration: () => Promise<void>,
  output: ViewOutput,
): Promise<void> {
  await providerStore.whenReady();
  const profiles = providerStore.list();
  if (!profiles.length) {
    await openConfiguration();
    return;
  }
  const text = strings();
  const picked = await vscode.window.showQuickPick(
    [
      ...profiles.map((p) => ({
        label: `${p.id === providerStore.activeProfileId ? "$(check) " : ""}${p.name}`,
        description: `${p.modelId} · ${p.protocolId}${p.reasoningEffort !== "off" ? ` · ${text.reasoning}: ${p.reasoningEffort}` : ""}`,
        id: p.id,
      })),
      { label: "$(add) " + text.manageModels, id: "" },
    ],
    { title: text.selectModel, matchOnDescription: true },
  );
  if (!picked) return;
  if (!picked.id) {
    await openConfiguration();
    return;
  }
  await providerStore.selectProfile(picked.id);
  await output.sendState();
}

export async function handleProfileMessage(
  message: ProfileMessage,
  providerStore: ProviderStore,
  output: ViewOutput,
  text: Strings,
): Promise<void> {
  if (message.type === "edit-profile") {
    // The state only lists {id, name, modelId, protocolId}; the form needs the full profile.
    await output.post({
      type: "open-config",
      editId: message.id,
      profile: providerStore.get(message.id),
    });
    return;
  }
  await providerStore.whenReady();
  if (message.type === "configure") {
    const profile = await providerStore.save(message.config, message.apiKey, {
      keyFrom: message.keyFrom,
    });
    await providerStore.selectProfile(profile.id);
    // State first, then the notice that closes the dialog: reopening right after a save then
    // reloads the profile just saved, never the previous one.
    await output.sendState();
    await output.notice("info", text.configured, "configured");
    return;
  }
  if (message.type === "select-profile") await providerStore.selectProfile(message.id);
  if (message.type === "delete-profile") await providerStore.deleteProfile(message.id);
  if (message.type === "reset-profiles") await providerStore.reset();
  await output.sendState();
}

export async function testProvider(
  config: ProviderDraft,
  apiKeyInput: string,
  providerStore: ProviderStore,
  providerClient: ProviderClient,
  output: ViewOutput,
): Promise<void> {
  const text = strings();
  const savedKey = await providerStore.getApiKey(config.id);
  const apiKey =
    apiKeyInput.trim() || savedKey || (config.protocolId === "ollama-native" ? "local" : "");
  if (!apiKey) {
    await output.notice("error", text.missingProvider);
    return;
  }
  await output.notice("info", text.testing);
  const result = await providerClient.test(config, apiKey);
  await output.notice(
    result.ok ? "info" : "error",
    result.ok ? text.testPassed : `${text.testFailed}: ${result.error ?? "Unknown error"}`,
  );
}
