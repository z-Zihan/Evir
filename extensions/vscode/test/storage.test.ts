import type * as vscode from "vscode";
import { describe, expect, it } from "vitest";
import { ConversationStore } from "../src/conversation-store";
import { ProviderStore } from "../src/provider-store";
import { providerConfigSchema, webviewMessageSchema } from "../src/types";

function contextFixture() {
  const global = new Map<string, unknown>();
  const workspace = new Map<string, unknown>();
  const secrets = new Map<string, string>();
  const state = (values: Map<string, unknown>) => ({
    get: <T>(key: string) => values.get(key) as T | undefined,
    update: (key: string, value: unknown) => {
      if (value === undefined) values.delete(key);
      else values.set(key, value);
      return Promise.resolve();
    },
    keys: () => [...values.keys()],
    setKeysForSync: () => undefined,
  });
  const context = {
    globalState: state(global),
    workspaceState: state(workspace),
    secrets: {
      get: (key: string) => Promise.resolve(secrets.get(key)),
      store: (key: string, value: string) => {
        secrets.set(key, value);
        return Promise.resolve();
      },
      delete: (key: string) => {
        secrets.delete(key);
        return Promise.resolve();
      },
      onDidChange: { dispose: () => undefined },
    },
  } as unknown as vscode.ExtensionContext;
  return { context, global, workspace, secrets };
}

const validConfig = {
  name: "Default",
  protocolId: "openai-compatible-chat" as const,
  baseUrl: "https://example.com/v1",
  modelId: "example-model",
  toolCalling: true,
};

describe("extension input validation", () => {
  it("accepts supported provider configuration and rejects unsafe UI messages", () => {
    expect(providerConfigSchema.safeParse({ id: "p1", ...validConfig }).success).toBe(true);
    expect(
      providerConfigSchema.safeParse({ id: "p1", ...validConfig, baseUrl: "not a url" }).success,
    ).toBe(false);
    expect(webviewMessageSchema.safeParse({ type: "send", text: "", mode: "agent" }).success).toBe(
      false,
    );
    expect(
      webviewMessageSchema.safeParse({ type: "approve", requestId: "not-a-uuid" }).success,
    ).toBe(false);
  });
});

describe("ProviderStore", () => {
  it("keeps profile metadata and API keys in separate storage and selects the saved profile", async () => {
    const fixture = contextFixture();
    const store = new ProviderStore(fixture.context);
    await store.whenReady();
    const profile = await store.save(validConfig, "secret-value");

    expect(store.getConfig()).toEqual(profile);
    expect(profile.reasoningEffort).toBe("off");
    expect(store.activeProfileId).toBe(profile.id);
    expect(await store.getApiKey()).toBe("secret-value");
    expect(JSON.stringify([...fixture.global.values()])).not.toContain("secret-value");
    expect(fixture.secrets.get(`evir.provider.apiKey.${profile.id}`)).toBe("secret-value");
  });

  it("keeps several profiles, switches between them and keeps each key separate", async () => {
    const fixture = contextFixture();
    const store = new ProviderStore(fixture.context);
    await store.whenReady();
    const fast = await store.save({ ...validConfig, name: "fast", modelId: "small" }, "key-fast");
    const deep = await store.save(
      { ...validConfig, name: "deep", modelId: "big", reasoningEffort: "high" },
      "key-deep",
    );
    expect(store.list().map((p) => p.id)).toEqual([fast.id, deep.id]);
    expect(store.getConfig()?.id).toBe(fast.id);

    await store.selectProfile(deep.id);
    expect(store.getConfig()?.id).toBe(deep.id);
    expect(store.getConfig()?.reasoningEffort).toBe("high");
    expect(await store.getApiKey()).toBe("key-deep");

    await store.deleteProfile(deep.id);
    expect(store.list().map((p) => p.id)).toEqual([fast.id]);
    expect(store.activeProfileId).toBe(fast.id);
    expect(await store.getApiKey(deep.id)).toBeUndefined();
  });

  it("does not erase a saved key when the settings field is left blank", async () => {
    const fixture = contextFixture();
    const store = new ProviderStore(fixture.context);
    await store.whenReady();
    const profile = await store.save(validConfig, "secret-value");
    await store.save({ ...validConfig, id: profile.id, modelId: "new-model" }, "");
    expect(await store.getApiKey()).toBe("secret-value");
    expect(store.list()).toHaveLength(1);
  });

  it("migrates the legacy single configuration and its key on first load", async () => {
    const fixture = contextFixture();
    fixture.global.set("evir.provider.config", {
      protocolId: "openai-compatible-chat",
      baseUrl: "https://legacy.example.com/v1",
      modelId: "legacy-model",
      toolCalling: false,
    });
    fixture.secrets.set("evir.provider.apiKey", "legacy-key");
    const store = new ProviderStore(fixture.context);
    await store.whenReady();

    expect(store.list()).toHaveLength(1);
    const migrated = store.getConfig();
    expect(migrated?.id).toBe("default");
    expect(migrated?.modelId).toBe("legacy-model");
    expect(migrated?.reasoningEffort).toBe("off");
    expect(await store.getApiKey()).toBe("legacy-key");
    expect(fixture.secrets.has("evir.provider.apiKey")).toBe(false);
    expect(fixture.global.has("evir.provider.config")).toBe(false);
  });

  it("reports a load error instead of silently showing 'not configured' when stored data is invalid", async () => {
    const fixture = contextFixture();
    fixture.global.set("evir.provider.profiles", {
      version: 2,
      activeId: "p1",
      profiles: [
        {
          id: "p1",
          name: "broken",
          protocolId: "openai-compatible-chat",
          baseUrl: "not a url",
          modelId: "m",
          toolCalling: true,
        },
      ],
    });
    const store = new ProviderStore(fixture.context);
    await store.whenReady();

    expect(store.getConfig()).toBeUndefined();
    expect(store.getLoadError()).toMatch(/baseUrl/);
    // the raw blob is untouched so it can be repaired
    expect(fixture.global.get("evir.provider.profiles")).toMatchObject({ version: 2 });
  });
});

describe("ConversationStore", () => {
  it("bounds persisted conversation history", async () => {
    const fixture = contextFixture();
    const store = new ConversationStore(fixture.context);
    for (let index = 0; index < 105; index += 1) {
      await store.append({
        id: String(index),
        role: "user",
        content: `Message ${index}`,
        createdAt: index,
      });
    }
    expect(store.list()).toHaveLength(100);
    expect(store.list()[0]?.id).toBe("5");
  });
});
