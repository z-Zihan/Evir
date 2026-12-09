import { describe, expect, it } from "vitest";
import { GLOBAL_USAGE_KEY, SESSION_USAGE_KEY, USAGE_VERSION, UsageStore } from "../src/usage-store";

function memento(values: Map<string, unknown>) {
  return {
    get: <T>(key: string) => values.get(key) as T | undefined,
    update: (key: string, value: unknown) => {
      if (value === undefined) values.delete(key);
      else values.set(key, value);
      return Promise.resolve();
    },
    keys: () => [...values.keys()],
  };
}

function fixture(global = new Map<string, unknown>(), workspace = new Map<string, unknown>()) {
  const context = {
    globalState: { ...memento(global), setKeysForSync: () => undefined },
    workspaceState: memento(workspace),
  } as unknown as ConstructorParameters<typeof UsageStore>[0];
  return { context, global, workspace };
}

const call = { inputTokens: 100, outputTokens: 20, totalTokens: 120 };

describe("UsageStore", () => {
  it("persists versioned session and all-time totals and reads them back", async () => {
    const { context, global, workspace } = fixture();
    const store = new UsageStore(context);
    await store.record(call, "s1");
    await store.record({ inputTokens: 1, outputTokens: 1 }, "s1");
    await store.record(call, "s2");

    expect(workspace.get(SESSION_USAGE_KEY)).toEqual({
      version: USAGE_VERSION,
      sessions: {
        s1: { inputTokens: 101, outputTokens: 21, totalTokens: 122, calls: 2 },
        s2: { inputTokens: 100, outputTokens: 20, totalTokens: 120, calls: 1 },
      },
    });
    expect(global.get(GLOBAL_USAGE_KEY)).toEqual({
      version: USAGE_VERSION,
      totals: { inputTokens: 201, outputTokens: 41, totalTokens: 242, calls: 3 },
    });

    const reloaded = new UsageStore(context);
    expect(reloaded.session("s1").calls).toBe(2);
    expect(reloaded.total().totalTokens).toBe(242);
    expect(reloaded.session("missing")).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      calls: 0,
    });
  });

  it("ignores calls without usage", async () => {
    const { context, global } = fixture();
    const store = new UsageStore(context);
    await store.record(undefined, "s1");
    await store.record({}, "s1");
    expect(store.total().calls).toBe(0);
    expect(global.has(GLOBAL_USAGE_KEY)).toBe(false);
  });

  it("falls back to zero on corrupt data and keeps a raw copy", () => {
    const global = new Map<string, unknown>([[GLOBAL_USAGE_KEY, "not an object"]]);
    const workspace = new Map<string, unknown>([
      [SESSION_USAGE_KEY, { version: USAGE_VERSION, sessions: { s1: { inputTokens: -5 } } }],
    ]);
    const store = new UsageStore(fixture(global, workspace).context);
    expect(store.total().calls).toBe(0);
    expect(store.session("s1").calls).toBe(0);
    expect(global.get(`${GLOBAL_USAGE_KEY}.raw`)).toBe("not an object");
    expect(workspace.get(`${SESSION_USAGE_KEY}.raw`)).toEqual({
      version: USAGE_VERSION,
      sessions: { s1: { inputTokens: -5 } },
    });
  });

  it("does not read data from another structure version", () => {
    const totals = { inputTokens: 1, outputTokens: 1, totalTokens: 2, calls: 1 };
    const global = new Map<string, unknown>([[GLOBAL_USAGE_KEY, { version: 99, totals }]]);
    const store = new UsageStore(fixture(global).context);
    expect(store.total().calls).toBe(0);
    expect(global.get(`${GLOBAL_USAGE_KEY}.raw`)).toEqual({ version: 99, totals });
  });

  it("counts a call of a deleted conversation only toward the total, and prunes dead entries", async () => {
    const { context } = fixture();
    const store = new UsageStore(context);
    await store.record(call, "old");
    await store.record(call, undefined, ["new"]);
    expect(store.session("old").calls).toBe(0);
    expect(store.total().calls).toBe(2);
  });

  it("forget() drops one conversation; reset() clears everything", async () => {
    const { context, global } = fixture();
    const store = new UsageStore(context);
    await store.record(call, "a");
    await store.record(call, "b");
    await store.forget("a");
    expect(store.session("a").calls).toBe(0);
    expect(store.session("b").calls).toBe(1);
    expect(store.total().calls).toBe(2);

    await store.reset();
    expect(store.session("b").calls).toBe(0);
    expect(store.total().calls).toBe(0);
    expect(global.get(GLOBAL_USAGE_KEY)).toMatchObject({ totals: { calls: 0 } });
  });

  it("adds to the all-time total another window persisted meanwhile", async () => {
    const shared = new Map<string, unknown>();
    const first = new UsageStore(fixture(shared).context);
    const second = new UsageStore(fixture(shared).context);
    await first.record(call, "a");
    await second.record(call, "b");
    expect(second.total().calls).toBe(2);
    expect(new UsageStore(fixture(shared).context).total().totalTokens).toBe(240);
  });
});
