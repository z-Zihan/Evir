// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { LOCAL_FILE_TOOLS } from "../../core/tools/builtin/local-file-tools";
import { SEARCH_AND_GIT_TOOLS } from "../../core/tools/builtin/search-and-git-tools";
import { WEB_FETCH_TOOLS } from "../../core/tools/builtin/web-fetch-tool";
import { SUBAGENT_TOOLS } from "../../core/tools/builtin/subagent-tool";
import { KNOWLEDGE_TOOLS } from "../../core/tools/builtin/knowledge-tools";
import { PROGRESSIVE_SKILL_TOOLS } from "../../core/plugins/progressive-skills";
import { BROWSER_TOOLS } from "../../core/tools/builtin/browser-tools";
import { CANVAS_TOOLS } from "../../core/tools/builtin/canvas-tools";
import { createRuntime } from "../create-runtime";

describe("createRuntime component assembly", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("assembles the complete built-in tool graph for Desktop", () => {
    vi.stubEnv("VITE_EVIR_TARGET", "desktop");

    const runtime = createRuntime();

    expect(runtime.target).toBe("desktop");
    expect(
      runtime.toolRegistry
        ?.list()
        .map(({ id }) => id)
        .sort(),
    ).toEqual(
      [
        ...LOCAL_FILE_TOOLS,
        ...SEARCH_AND_GIT_TOOLS,
        ...WEB_FETCH_TOOLS,
        ...SUBAGENT_TOOLS,
        ...CANVAS_TOOLS,
        ...BROWSER_TOOLS,
        ...KNOWLEDGE_TOOLS,
        ...PROGRESSIVE_SKILL_TOOLS,
      ]
        .map(({ id }) => id)
        .sort(),
    );
    // Computer use and background tasks are the opt-in components: present
    // but disabled by default, so their tools only appear after the user
    // turns them on.
    const optIn = new Set(["evir.tools.computer-use", "evir.tools.background-tasks"]);
    const states = runtime.componentRuntime?.inspect() ?? [];
    expect(states.filter(({ id }) => !optIn.has(id)).every(({ state }) => state === "active")).toBe(
      true,
    );
    expect(states.find(({ id }) => id === "evir.tools.computer-use")?.state).toBe("disabled");
    expect(states.find(({ id }) => id === "evir.tools.background-tasks")?.state).toBe("disabled");
  });

  it("registers the background-task tools when the component configuration enables them", () => {
    vi.stubEnv("VITE_EVIR_TARGET", "desktop");

    const runtime = createRuntime({
      componentConfiguration: { "evir.tools.background-tasks": { enabled: true } },
    });

    expect(runtime.has("backgroundTasks")).toBe(true);
    expect(
      runtime.componentRuntime?.inspect().find(({ id }) => id === "evir.tools.background-tasks")
        ?.state,
    ).toBe("active");
    expect(runtime.toolRegistry?.get("background_task_start")?.riskLevel).toBe("L3");
    expect(runtime.toolRegistry?.get("background_task_stop")?.riskLevel).toBe("L3");
    expect(runtime.toolRegistry?.get("background_task_status")?.riskLevel).toBe("L1");
    expect(runtime.toolRegistry?.get("background_task_output")?.riskLevel).toBe("L1");
    expect(runtime.toolRegistry?.get("background_task_wait")?.riskLevel).toBe("L1");
  });

  it("applies component configuration before exposing the Runtime", () => {
    vi.stubEnv("VITE_EVIR_TARGET", "desktop");

    const runtime = createRuntime({
      componentConfiguration: {
        "evir.tools.terminal": { enabled: false },
      },
    });

    expect(runtime.toolRegistry?.get("run_command")).toBeUndefined();
    expect(runtime.toolRegistry?.get("read_file")).toBeDefined();
    expect(
      runtime.componentRuntime?.inspect().find(({ id }) => id === "evir.tools.terminal")?.state,
    ).toBe("disabled");
  });

  it("does not expose Desktop tool components in Web", () => {
    vi.stubEnv("VITE_EVIR_TARGET", "web");

    const runtime = createRuntime();

    expect(runtime.target).toBe("web");
    // Web keeps only the target-agnostic knowledge & progressive skill tools.
    expect(
      runtime.toolRegistry
        ?.list()
        .map(({ id }) => id)
        .sort(),
    ).toEqual(["load_skill", "search_knowledge", "skill_read_asset"]);
  });

  it("keeps background tasks incompatible in Web even when enabled", () => {
    vi.stubEnv("VITE_EVIR_TARGET", "web");

    const runtime = createRuntime({
      componentConfiguration: { "evir.tools.background-tasks": { enabled: true } },
    });

    expect(
      runtime.componentRuntime?.inspect().find(({ id }) => id === "evir.tools.background-tasks")
        ?.state,
    ).toBe("incompatible");
    expect(runtime.toolRegistry?.list().some(({ id }) => id.startsWith("background_task_"))).toBe(
      false,
    );
  });
});
