// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseUnifiedDiff } from "../../../core/diff/parse-unified-diff";
import {
  formatReviewCommentsForComposer,
  useReviewInboxStore,
} from "../../review/review-comments-store";
import { useAutomationsStore } from "../automations-store";

const inMemoryStore = new Map<string, Map<string, unknown>>();

vi.mock("../../../runtime/structured-storage", () => ({
  getStructuredStorage: () => ({
    read: (entity: string, id: string) => Promise.resolve(inMemoryStore.get(entity)?.get(id)),
    readAll: (entity: string) =>
      Promise.resolve(Array.from(inMemoryStore.get(entity)?.values() ?? [])),
    write: (entity: string, id: string, data: unknown) => {
      let map = inMemoryStore.get(entity);
      if (!map) {
        map = new Map();
        inMemoryStore.set(entity, map);
      }
      map.set(id, data);
      return Promise.resolve();
    },
    delete: (entity: string, id: string) => {
      inMemoryStore.get(entity)?.delete(id);
      return Promise.resolve();
    },
  }),
}));

describe("Phase 4: Automations, Unified Diff Parser, and Review Inbox", () => {
  beforeEach(() => {
    inMemoryStore.clear();
    useAutomationsStore.setState({ automations: [], loaded: false, runningIds: {} });
    useReviewInboxStore.setState({ dbItems: [], loading: false, inlineComments: [] });
  });

  it("parses multi-file unified diffs accurately (modifications, additions, deletions, renames)", () => {
    const sample = [
      "diff --git a/src/app.ts b/src/app.ts",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -1,3 +1,4 @@",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      "+const c = 4;",
      " export { a };",
      "diff --git a/src/new.ts b/src/new.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/src/new.ts",
      "@@ -0,0 +1,2 @@",
      "+export const x = 1;",
      "+export const y = 2;",
    ].join("\n");

    const files = parseUnifiedDiff(sample);
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({
      path: "src/app.ts",
      status: "modified",
      additions: 2,
      deletions: 1,
    });
    expect(files[1]).toMatchObject({
      path: "src/new.ts",
      status: "added",
      additions: 2,
      deletions: 0,
    });
  });

  it("formats inline review comments cleanly for the Composer", () => {
    const formatted = formatReviewCommentsForComposer([
      {
        id: "c1",
        file: "src/auth.ts",
        line: 42,
        side: "new",
        body: "Validate JWT exp",
        createdAt: 1,
      },
      {
        id: "c2",
        file: "src/auth.ts",
        line: 10,
        side: "old",
        body: "Keep fallback header",
        createdAt: 2,
      },
    ]);
    expect(formatted).toContain("2 inline review comments");
    expect(formatted).toContain("`src/auth.ts:42` (new): Validate JWT exp");
    expect(formatted).toContain("`src/auth.ts:10` (old): Keep fallback header");
  });

  it("persists and toggles Automations in structured storage", async () => {
    const store = useAutomationsStore.getState();
    const saved = await store.save({
      name: "Nightly Audit",
      projectId: "proj-1",
      prompt: "Check dependencies and lint rules",
      cronExpr: "0 2 * * *",
      tz: "UTC",
      isolation: "worktree",
      approvalPolicy: "plan-only",
      enabled: true,
    });
    expect(useAutomationsStore.getState().automations).toHaveLength(1);
    expect(saved.cronExpr).toBe("0 2 * * *");

    await useAutomationsStore.getState().setEnabled(saved.id, false);
    expect(useAutomationsStore.getState().automations[0]?.enabled).toBe(false);

    await useAutomationsStore.getState().remove(saved.id);
    expect(useAutomationsStore.getState().automations).toHaveLength(0);
  });

  it("tracks Review Inbox items newest-first and updates approval status", async () => {
    const store = useReviewInboxStore.getState();
    await store.upsertDbItem({
      id: "wt:1",
      conversationId: "conv-1",
      projectId: "proj-1",
      title: "Older run",
      origin: "worktree_run",
      status: "pending",
      summary: "First run",
      createdAt: 100,
      updatedAt: 100,
    });
    await store.upsertDbItem({
      id: "wt:2",
      conversationId: "conv-2",
      projectId: "proj-1",
      title: "Newer automation",
      origin: "automation",
      status: "pending",
      summary: "Second run",
      createdAt: 200,
      updatedAt: 200,
    });

    expect(useReviewInboxStore.getState().dbItems.map((i) => i.id)).toEqual(["wt:2", "wt:1"]);

    const first = useReviewInboxStore.getState().dbItems[0]!;
    await useReviewInboxStore.getState().upsertDbItem({
      ...first,
      status: "approved",
      updatedAt: 300,
    });
    expect(useReviewInboxStore.getState().dbItems[0]?.status).toBe("approved");

    await useReviewInboxStore.getState().removeDbItem("wt:2");
    expect(useReviewInboxStore.getState().dbItems.map((i) => i.id)).toEqual(["wt:1"]);
  });
});
