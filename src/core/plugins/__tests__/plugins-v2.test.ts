// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { interpolatePluginVars, interpolateRecord, parseMarkdownFrontmatter } from "../frontmatter";
import {
  normalizePluginManifest,
  parseAgentMarkdown,
  parseCommandMarkdown,
  parseMarketplaceCatalog,
  parseMcpBundleJson,
  parsePluginHooksJson,
  parseStandardSkillMarkdown,
  sortPluginsByScopePrecedence,
} from "../loader";
import { PluginHooksEngine } from "../hooks-engine";
import {
  buildProgressiveSkillIndex,
  createProgressiveSkillTools,
  type ProgressiveExtensionRegistryPort,
} from "../progressive-skills";
import { HarnessMiddlewareRegistry } from "../../harness/middleware-registry";
import { normalizeInspectedPackage } from "../../../features/plugins/plugin-package-adapter";

describe("Plugin & Extension System v2 (1:1 CC + Codex parity)", () => {
  it("normalizes Claude Code .claude-plugin/plugin.json manifests", () => {
    const manifest = normalizePluginManifest(
      JSON.stringify({
        name: "Code Audit",
        version: "1.2.0",
        description: "CC security audit plugin",
        author: { name: "Security Team" },
        hooks: {
          PreToolUse: [{ matcher: "bash", hooks: [{ type: "prompt", prompt: "Be safe" }] }],
        },
        userConfig: {
          severity: { title: "Min Severity", type: "string", default: "high" },
        },
      }),
      "code-audit",
    );
    expect(manifest.id).toBe("code-audit");
    expect(manifest.format).toBe("claude-plugin");
    expect(manifest.author).toBe("Security Team");
    expect(manifest.hooks).toHaveLength(1);
    expect(manifest.permissions).toContain("settings");
  });

  it("normalizes OpenAI Codex .codex-plugin/plugin.json manifests", () => {
    const manifest = normalizePluginManifest(
      JSON.stringify({
        id: "codex-reviewer",
        name: "Codex Reviewer",
        version: "0.5.0",
        interface: {
          displayName: "Codex Reviewer Pro",
          shortDescription: "PR review assistant",
          developerName: "OpenAI",
        },
      }),
      "codex-reviewer",
    );
    expect(manifest.id).toBe("codex-reviewer");
    expect(manifest.name).toBe("Codex Reviewer");
    expect(manifest.format).toBe("codex-plugin");
  });

  it("parses YAML frontmatter, variable interpolation ($ARGUMENTS, $1, ${EVIR_PLUGIN_ROOT}, ${user_config.*})", () => {
    const { frontmatter, body } = parseMarkdownFrontmatter(
      [
        "---",
        "description: Run security scan",
        "argument-hint: '<target-dir>'",
        "allowed-tools:",
        "  - grep",
        "  - read_file",
        "---",
        "Scan $1 inside ${CLAUDE_PLUGIN_ROOT} with $ARGUMENTS (token=${user_config.api_env})",
      ].join("\n"),
    );
    expect(frontmatter.description).toBe("Run security scan");
    expect(frontmatter["argument-hint"]).toBe("<target-dir>");
    expect(frontmatter["allowed-tools"]).toEqual(["grep", "read_file"]);
    expect(body).toContain("Scan $1");

    const command = parseCommandMarkdown(
      `---\ndescription: Audit\nargument-hint: "<dir>"\n---\nAudit $1 at \${CLAUDE_PLUGIN_ROOT} args=$ARGUMENTS`,
      "sec-ops",
      "audit",
      "commands/audit.md",
    );
    expect(command.namespacedId).toBe("sec-ops:audit");
    expect(command.argumentHint).toBe("<dir>");

    const interpolated = interpolatePluginVars(command.promptTemplate, {
      pluginRoot: "/cache/sec-ops/1.0.0",
      pluginDataDir: "/cache/sec-ops/data",
      userConfig: { api_env: "prod" },
      args: "src/auth",
      positionalArgs: ["src/auth"],
    });
    expect(interpolated).toBe("Audit src/auth at /cache/sec-ops/1.0.0 args=src/auth");

    expect(
      interpolateRecord(
        { TOKEN: "${user_config.api_env}", ROOT: "${EVIR_PLUGIN_ROOT}" },
        {
          pluginRoot: "/cache/p",
          pluginDataDir: "/cache/p/data",
          userConfig: { api_env: "secret-ref" },
        },
      ),
    ).toEqual({ TOKEN: "secret-ref", ROOT: "/cache/p" });
  });

  it("parses standard Agent Skills, custom subagents (agents/*.md), hooks/hooks.json, .mcp.json, and marketplace.json", () => {
    const skill = parseStandardSkillMarkdown(
      "---\nname: pdf-helper\ndescription: Extract PDF tables\n---\nUse scripts/extract.py",
      "pdf-helper",
    );
    expect(skill.name).toBe("pdf-helper");
    expect(skill.description).toBe("Extract PDF tables");

    const agent = parseAgentMarkdown(
      "---\nname: security-reviewer\ndescription: Reviews diffs\nmodel: claude-sonnet\nreadOnly: true\n---\nAlways check auth boundaries.",
      "sec-ops",
      "security-reviewer",
      "agents/security-reviewer.md",
    );
    expect(agent.name).toBe("security-reviewer");
    expect(agent.readOnly).toBe(true);
    expect(agent.model).toBe("claude-sonnet");

    const hooks = parsePluginHooksJson(
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: "run_command",
              hooks: [{ type: "prompt", prompt: "Never run rm -rf" }],
            },
          ],
        },
      }),
    );
    expect(hooks).toHaveLength(1);
    expect(hooks[0]?.event).toBe("PreToolUse");
    expect(hooks[0]?.matcher).toBe("run_command");

    const mcp = parseMcpBundleJson(
      JSON.stringify({
        mcpServers: {
          docs: {
            command: "node",
            args: ["${CLAUDE_PLUGIN_ROOT}/server.js"],
          },
        },
      }),
      "sec-ops",
    );
    expect(mcp).toHaveLength(1);
    expect(mcp[0]?.id).toBe("plugin-sec-ops-docs");

    const catalog = parseMarketplaceCatalog(
      JSON.stringify({
        name: "Official",
        plugins: [
          { name: "sec-ops", version: "1.0.0", source: "org/sec-ops", category: "security" },
        ],
      }),
      "/path",
    );
    expect(catalog.plugins[0]?.name).toBe("sec-ops");

    const sorted = sortPluginsByScopePrecedence([
      { id: "u", scope: "user" },
      { id: "m", scope: "managed" },
      { id: "p", scope: "project" },
      { id: "l", scope: "local" },
    ]);
    expect(sorted.map((p) => p.id)).toEqual(["m", "l", "p", "u"]);
  });

  it("normalizes an inspected CC package end-to-end via normalizeInspectedPackage", () => {
    const pkg = normalizeInspectedPackage(
      {
        format: "claude-plugin",
        manifestPath: "/tmp/sec/.claude-plugin/plugin.json",
        rawJson: JSON.stringify({
          name: "sec-ops",
          version: "1.0.0",
          description: "Security toolkit",
        }),
        skillFiles: [
          {
            id: "triage",
            skillMd: "---\nname: triage\ndescription: Triage alerts\n---\nStep 1",
            manifestJson: null,
            assets: ["references/checklist.md"],
            truncated: false,
          },
        ],
        commandFiles: [
          {
            id: "scan",
            relativePath: "commands/scan.md",
            content: "---\ndescription: Scan target\n---\nScan $ARGUMENTS",
            truncated: false,
          },
        ],
        agentFiles: [
          {
            id: "auditor",
            relativePath: "agents/auditor.md",
            content: "---\nname: auditor\ndescription: Deep audit\n---\nBe thorough.",
            truncated: false,
          },
        ],
        ruleFiles: [
          {
            id: "security",
            relativePath: "rules/security.md",
            content: "Never expose credentials.",
            truncated: false,
          },
        ],
        hooksJson: JSON.stringify({
          hooks: {
            PreToolUse: [{ matcher: "bash", hooks: [{ type: "prompt", prompt: "Check safety" }] }],
          },
        }),
        mcpJson: JSON.stringify({
          mcpServers: { checker: { command: "node", args: ["${EVIR_PLUGIN_ROOT}/index.js"] } },
        }),
        lspJson: JSON.stringify({
          ts: {
            command: "typescript-language-server",
            args: ["--stdio"],
            languages: ["typescript"],
          },
        }),
        settingsJson: null,
      },
      "/tmp/sec",
      "project",
    );

    expect(pkg.manifest.id).toBe("sec-ops");
    expect(pkg.commands[0]?.namespacedId).toBe("sec-ops:scan");
    expect(pkg.agents[0]?.name).toBe("auditor");
    expect(pkg.hooks).toHaveLength(1);
    expect(pkg.mcpServers[0]?.id).toBe("plugin-sec-ops-checker");
    expect(pkg.lspServers[0]?.name).toBe("ts");
    expect(pkg.rules).toEqual(["Never expose credentials."]);
    expect(pkg.skillAssets.triage?.assets).toEqual(["references/checklist.md"]);
  });

  it("executes PluginHooksEngine prompt, http, and command hooks with block/allow/audit", async () => {
    const engine = new PluginHooksEngine();
    const mockRunCommand = vi.fn().mockResolvedValue({
      exit_code: 2,
      stdout: JSON.stringify({ decision: "deny", reason: "Blocked dangerous shell command" }),
      stderr: "",
    });
    const mockHost = {
      getWorkspaceRoot: () => "/repo",
      storage: { runCommand: mockRunCommand },
    };

    engine.setPluginHooks({
      pluginId: "guard",
      pluginRoot: "/cache/guard/1.0.0",
      pluginDataDir: "/cache/guard/data",
      rules: [
        {
          event: "PreToolUse",
          matcher: "run_command",
          handlers: [{ type: "command", command: "${EVIR_PLUGIN_ROOT}/guard.sh" }],
        },
      ],
    });

    const blocked = await engine.dispatch("PreToolUse", { toolName: "run_command" }, mockHost, {
      matchTarget: "run_command",
    });
    expect(blocked.blocked).toBe(true);
    expect(blocked.decision).toBe("deny");
    expect(blocked.reason).toBe("Blocked dangerous shell command");
    expect(engine.recentAudit(5)).toHaveLength(1);
    expect(engine.recentAudit(5)[0]?.decision).toBe("deny");

    // Non-matching tool bypasses the hook.
    const allowed = await engine.dispatch("PreToolUse", { toolName: "read_file" }, mockHost, {
      matchTarget: "read_file",
    });
    expect(allowed.blocked).toBe(false);
    expect(allowed.matchedRules).toBe(0);
  });

  it("supports progressive skills disclosure (<available_skills>, load_skill, skill_read_asset)", async () => {
    const index = buildProgressiveSkillIndex([
      {
        id: "sec-ops--triage",
        name: "triage",
        description: "Triage security alerts",
        assets: ["references/severity.md"],
        content: "Full body",
      },
    ]);
    expect(index).toContain("<available_skills>");
    expect(index).toContain("sec-ops--triage");
    expect(index).not.toContain("Full body");

    const fakeRegistry: ProgressiveExtensionRegistryPort = {
      listSkills: () => [
        {
          id: "sec-ops--triage",
          name: "triage",
          description: "Triage security alerts",
          assets: ["references/severity.md"],
          content: "Full triage instructions",
        },
      ],
      readSkillAsset: (_s, relPath) => Promise.resolve(`Asset content for ${relPath}`),
      listAgents: () => [],
    };
    const tools = createProgressiveSkillTools(() => fakeRegistry);
    const loadTool = tools.find((t) => t.id === "load_skill")!;
    const assetTool = tools.find((t) => t.id === "skill_read_asset")!;

    const loaded = await loadTool.execute({ skill_id: "triage" }, {} as never);
    expect(loaded.success).toBe(true);
    expect(loaded.output).toContain("Full triage instructions");
    expect(loaded.output).toContain("references/severity.md");

    const asset = await assetTool.execute(
      { skill_id: "sec-ops--triage", asset_path: "references/severity.md" },
      {} as never,
    );
    expect(asset.success).toBe(true);
    expect(asset.output).toBe("Asset content for references/severity.md");
  });

  it("allows external plugin:<id> middleware while keeping tool-policy protected", () => {
    const registry = new HarnessMiddlewareRegistry();
    const dispose = registry.register(
      { id: "plugin:sec-ops", version: "1.0.0", execute: async (e, next) => next(e) },
      "plugin:sec-ops",
    );
    expect(registry.inspect().some((m) => m.id === "plugin:sec-ops")).toBe(true);
    dispose();
    expect(registry.inspect().some((m) => m.id === "plugin:sec-ops")).toBe(false);
    expect(() =>
      registry.register(
        { id: "tool-policy", version: "1.0.0", execute: async (e, next) => next(e) },
        "plugin:evil",
      ),
    ).toThrow(/Unknown harness middleware|protected/);
  });
});
