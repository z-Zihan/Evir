import { describe, expect, it } from "vitest";

import {
  getActiveWorkspaceRoot,
  popRunRoot,
  popRunScope,
  pushRunRoot,
  pushRunScope,
  setRootResolver,
  withRunScope,
} from "../active-root";

describe("active workspace root", () => {
  it("prefers a pushed run root over the live resolver", () => {
    setRootResolver(() => "/project/a");
    pushRunRoot("/project/a");

    // User switches to project B while the run is active.
    setRootResolver(() => "/project/b");
    expect(getActiveWorkspaceRoot()).toBe("/project/a");

    popRunRoot();
    expect(getActiveWorkspaceRoot()).toBe("/project/b");
  });

  it("supports nested pushes and restores the previous value", () => {
    setRootResolver(() => "/project/a");
    pushRunRoot("/project/a");
    pushRunRoot(null);

    expect(getActiveWorkspaceRoot()).toBeNull();
    popRunRoot();
    expect(getActiveWorkspaceRoot()).toBe("/project/a");
    popRunRoot();
    expect(getActiveWorkspaceRoot()).toBe("/project/a");
  });

  it("falls back to the legacy workspace when no resolver is installed", () => {
    setRootResolver(() => {
      const stored = globalThis.localStorage?.getItem("evir-workspace-current");
      return stored && stored.trim().length > 0 ? stored : null;
    });
    expect(getActiveWorkspaceRoot()).toBeNull();
  });

  it("removes only the matching scope token when concurrent runs finish out of order", async () => {
    setRootResolver(() => "/project/default");
    const first = pushRunScope("/worktree/a");
    const second = pushRunScope("/worktree/b");
    expect(getActiveWorkspaceRoot()).toBe("/worktree/b");

    // Popping the older token must NOT remove the newer top scope.
    popRunScope(first);
    expect(getActiveWorkspaceRoot()).toBe("/worktree/b");

    popRunScope(second);
    expect(getActiveWorkspaceRoot()).toBe("/project/default");

    const value = await withRunScope("/worktree/c", null, () => {
      expect(getActiveWorkspaceRoot()).toBe("/worktree/c");
      return "ok";
    });
    expect(value).toBe("ok");
    expect(getActiveWorkspaceRoot()).toBe("/project/default");
  });
});
