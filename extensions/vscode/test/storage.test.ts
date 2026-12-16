import type * as vscode from "vscode";
import { describe, expect, it } from "vitest";
import { ConversationStore, MAX_SESSIONS } from "../src/conversation-store";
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

  it("carries the source profile of a “Save as new” through the configure message", () => {
    const parsed = webviewMessageSchema.safeParse({
      type: "configure",
      config: validConfig,
      apiKey: "",
      keyFrom: "p-1234abcd",
    });
    expect(parsed.success && parsed.data.type === "configure" && parsed.data.keyFrom).toBe(
      "p-1234abcd",
    );
    expect(
      webviewMessageSchema.safeParse({
        type: "configure",
        config: validConfig,
        apiKey: "",
        keyFrom: "",
      }).success,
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

  it("“Save as new” with a blank key field gives the copy the source profile's key", async () => {
    const fixture = contextFixture();
    const store = new ProviderStore(fixture.context);
    await store.whenReady();
    const source = await store.save(validConfig, "secret-value");
    const copy = await store.save({ ...validConfig, idleTimeoutSeconds: 100 }, "", {
      keyFrom: source.id,
    });
    expect(copy.id).not.toBe(source.id);
    expect(store.list()).toHaveLength(2);
    expect(await store.getApiKey(copy.id)).toBe("secret-value");
    expect(await store.getApiKey(source.id)).toBe("secret-value");
    expect(store.get(source.id)?.idleTimeoutSeconds).toBeUndefined();
    // Independent afterwards: deleting the copy does not touch the source's key.
    await store.deleteProfile(copy.id);
    expect(await store.getApiKey(source.id)).toBe("secret-value");
  });

  it("a key typed for the copy wins over the source's; keyFrom never overwrites an existing profile's key", async () => {
    const fixture = contextFixture();
    const store = new ProviderStore(fixture.context);
    await store.whenReady();
    const a = await store.save({ ...validConfig, name: "a" }, "key-a");
    const b = await store.save({ ...validConfig, name: "b" }, "key-b");
    const typed = await store.save({ ...validConfig, name: "c" }, "key-c", { keyFrom: a.id });
    expect(await store.getApiKey(typed.id)).toBe("key-c");
    await store.save({ ...validConfig, id: b.id, name: "b2" }, "", { keyFrom: a.id });
    expect(await store.getApiKey(b.id)).toBe("key-b");
    const orphan = await store.save({ ...validConfig, name: "d" }, "", { keyFrom: "p-missing" });
    expect(await store.getApiKey(orphan.id)).toBeUndefined();
  });

  it("persists idleTimeoutSeconds with the profile metadata (globalState), not with the key", async () => {
    const fixture = contextFixture();
    const store = new ProviderStore(fixture.context);
    await store.whenReady();
    const profile = await store.save({ ...validConfig, idleTimeoutSeconds: 120 }, "secret-value");
    expect(profile.idleTimeoutSeconds).toBe(120);
    const saved = fixture.global.get("evir.provider.profiles") as {
      profiles: Array<{ idleTimeoutSeconds?: number }>;
    };
    expect(saved.profiles[0]?.idleTimeoutSeconds).toBe(120);
    expect(fixture.secrets.get(`evir.provider.apiKey.${profile.id}`)).toBe("secret-value");
    // A reload sees the same value.
    const reloaded = new ProviderStore(fixture.context);
    await reloaded.whenReady();
    expect(reloaded.getConfig()?.idleTimeoutSeconds).toBe(120);
    await expect(store.save({ ...validConfig, idleTimeoutSeconds: 4 }, "")).rejects.toThrow(
      /idleTimeoutSeconds/,
    );
  });

  it("loads profiles saved before idleTimeoutSeconds existed without the field", async () => {
    const fixture = contextFixture();
    fixture.global.set("evir.provider.profiles", {
      version: 2,
      activeId: "p1",
      profiles: [{ id: "p1", ...validConfig, reasoningEffort: "off" }],
    });
    const store = new ProviderStore(fixture.context);
    await store.whenReady();
    expect(store.getLoadError()).toBeUndefined();
    expect(store.getConfig()?.idleTimeoutSeconds).toBeUndefined();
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
  const message = (index: number) => ({
    id: String(index),
    role: "user" as const,
    content: `Message ${index}`,
    createdAt: index,
  });

  it("bounds the message history of a session and derives a title from the first user message", async () => {
    const fixture = contextFixture();
    const store = new ConversationStore(fixture.context);
    for (let index = 0; index < 105; index += 1) await store.append(message(index));
    const active = store.active();
    expect(active?.messages).toHaveLength(100);
    expect(active?.messages[0]?.id).toBe("5");
    expect(active?.title).toBe("Message 0");
  });

  it("keeps several conversations, switches between them and remembers mode and profile", async () => {
    const fixture = contextFixture();
    const store = new ConversationStore(fixture.context);
    await store.append(
      { ...message(1), content: "first question" },
      { mode: "ask", profileId: "p-fast" },
    );
    const first = store.active();
    const second = await store.create("agent", "p-deep");
    expect(store.active()?.id).toBe(second.id);
    expect(store.list().map((s) => s.id)).toEqual([second.id, first?.id]);
    expect(second.mode).toBe("agent");
    expect(second.profileId).toBe("p-deep");

    await store.append(message(2));
    expect(store.active()?.messages).toHaveLength(1);
    expect(store.get(first!.id)?.messages).toHaveLength(1);

    await store.select(first!.id);
    expect(store.active()?.id).toBe(first!.id);
    expect(store.active()?.title).toBe("first question");
  });

  it("renames and deletes conversations, activating the most recent one left", async () => {
    const fixture = contextFixture();
    const store = new ConversationStore(fixture.context);
    const a = await store.create();
    await store.append(message(1));
    const b = await store.create();
    await store.rename(b.id, "  Deep dive  ");
    expect(store.get(b.id)?.title).toBe("Deep dive");
    await store.delete(b.id);
    expect(store.list().map((s) => s.id)).toEqual([a.id]);
    expect(store.active()?.id).toBe(a.id);
  });

  it("caps the number of conversations without touching the new one", async () => {
    const fixture = contextFixture();
    const store = new ConversationStore(fixture.context);
    for (let index = 0; index < MAX_SESSIONS + 5; index += 1) await store.create();
    expect(store.list()).toHaveLength(MAX_SESSIONS);
    expect(store.active()).toBeDefined();
  });

  it("writes a reply into the conversation the run started in, not the active one", async () => {
    const fixture = contextFixture();
    const store = new ConversationStore(fixture.context);
    await store.append(message(1));
    const first = store.active()!;
    await store.create("agent", "p-deep");
    await store.append({ ...message(2), role: "assistant" }, { sessionId: first.id });
    expect(store.get(first.id)?.messages).toHaveLength(2);
    expect(store.active()?.messages).toHaveLength(0);
  });

  it("remembers the mode per conversation and applies it when switching back", async () => {
    const fixture = contextFixture();
    const store = new ConversationStore(fixture.context);
    await store.create("ask");
    await store.setMode("agent");
    expect(store.active()?.mode).toBe("agent");
    const agentId = store.active()!.id;
    await store.create("ask");
    await store.setMode("ask");
    await store.select(agentId);
    expect(store.active()?.mode).toBe("agent");
  });

  it("evicts the conversation touched longest ago when the cap is hit", async () => {
    const fixture = contextFixture();
    const store = new ConversationStore(fixture.context);
    for (let index = 0; index < MAX_SESSIONS; index += 1) await store.create();
    const oldest = store.list().at(-1)!;
    await store.create();
    expect(store.list()).toHaveLength(MAX_SESSIONS);
    expect(store.get(oldest.id)).toBeUndefined();
  });

  it("drops a late reply for a conversation that was deleted instead of re-creating it", async () => {
    const fixture = contextFixture();
    const store = new ConversationStore(fixture.context);
    await store.append(message(1));
    const first = store.active()!;
    await store.create("ask");
    const activeBefore = store.active()!.id;
    await store.delete(first.id);
    const result = await store.append(
      { ...message(2), role: "assistant" },
      { sessionId: first.id },
    );
    expect(result).toBeUndefined();
    expect(store.get(first.id)).toBeUndefined();
    expect(store.active()?.id).toBe(activeBefore);
    expect(store.list()).toHaveLength(1);
  });

  it("keeps Ask as a draft pick on a fresh install and applies it to the first message, without creating an empty record", async () => {
    const fixture = contextFixture();
    const store = new ConversationStore(fixture.context);
    await store.setMode("ask");
    expect(store.active()).toBeUndefined();
    expect(store.list()).toHaveLength(0);
    expect(store.pendingMode()).toBe("ask");
    const session = await store.append({ id: "u1", role: "user", content: "hi", createdAt: 1 });
    expect(session?.mode).toBe("ask");
    expect(store.pendingMode()).toBeUndefined();
  });

  it("a new conversation is a draft: nothing persisted until the first message", async () => {
    const fixture = contextFixture();
    const store = new ConversationStore(fixture.context);
    await store.append({ id: "u1", role: "user", content: "first", createdAt: 1 });
    expect(store.list()).toHaveLength(1);
    await store.startDraft();
    expect(store.active()).toBeUndefined();
    expect(store.list()).toHaveLength(1);
    await store.setPermission("read-only");
    expect(store.list()).toHaveLength(1);
    const second = await store.append({ id: "u2", role: "user", content: "second", createdAt: 2 });
    expect(store.list()).toHaveLength(2);
    expect(second?.permission).toBe("read-only");
  });

  it("drops empty conversations left over from older builds on load", () => {
    const fixture = contextFixture();
    fixture.workspace.set("evir.conversations", {
      version: 2,
      activeId: "empty",
      sessions: [
        { id: "empty", title: "", createdAt: 1, updatedAt: 1, messages: [] },
        {
          id: "real",
          title: "hi",
          createdAt: 2,
          updatedAt: 2,
          messages: [{ id: "u1", role: "user", content: "hi", createdAt: 2 }],
        },
      ],
    });
    const store = new ConversationStore(fixture.context);
    expect(store.list().map((s) => s.id)).toEqual(["real"]);
    expect(store.active()?.id).toBe("real");
  });

  it("migrates the legacy single conversation on first load", async () => {
    const fixture = contextFixture();
    fixture.workspace.set("evir.conversation.messages", [
      { id: "u1", role: "user", content: "legacy question", createdAt: 1 },
      { id: "a1", role: "assistant", content: "legacy answer", createdAt: 2 },
    ]);
    const store = new ConversationStore(fixture.context);
    expect(store.list()).toHaveLength(1);
    expect(store.active()?.title).toBe("legacy question");
    expect(store.active()?.messages).toHaveLength(2);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fixture.workspace.has("evir.conversation.messages")).toBe(false);
  });
});
