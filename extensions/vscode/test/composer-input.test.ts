import { describe, expect, it } from "vitest";
import { strings } from "../src/localization";
import type { ProviderProfile } from "../src/types";
import { agentDisclosure, composeMessage, insertDraftText } from "../src/webview/ui/composer-input";

describe("agent disclosure", () => {
  const labels = strings("zh");
  const workspace = { workspaceName: "project", workspaceTrusted: true, workspaceLocal: true };
  const config: ProviderProfile = {
    id: "local",
    name: "Local",
    protocolId: "ollama-native",
    baseUrl: "http://127.0.0.1:11434",
    modelId: "model",
    reasoningEffort: "off",
    toolCalling: true,
  };

  it("reports the workspace constraints in order before model capability", () => {
    const remote = { ...workspace, workspaceLocal: false };
    const untrusted = { ...remote, workspaceTrusted: false };
    expect(agentDisclosure({ ...untrusted, workspaceName: "" }, labels)).toBe(labels.noWorkspace);
    expect(agentDisclosure(untrusted, labels)).toBe(labels.untrustedWorkspace);
    expect(agentDisclosure(remote, labels)).toBe(labels.remoteWorkspace);
  });

  it("requires a tool-capable profile even in a trusted local workspace", () => {
    expect(agentDisclosure(workspace, labels)).toBe(labels.noTools);
    expect(
      agentDisclosure({ ...workspace, config: { ...config, toolCalling: false } }, labels),
    ).toBe(labels.noTools);
    expect(agentDisclosure({ ...workspace, config }, labels)).toBe("");
  });
});

describe("composer text", () => {
  it("appends host text verbatim, preserving an existing nonempty draft", () => {
    expect(insertDraftText("  keep  ", " new\n")).toBe("  keep  \n new\n");
    expect(insertDraftText(" \n ", " new\n")).toBe(" new\n");
  });

  it("separates attachments with a line break and the draft with a blank line", () => {
    const attachments = [{ text: " a\n" }, { text: " b " }];
    expect(composeMessage(attachments, "  ask\nmore  ")).toBe("a\nb\n\nask\nmore");
    expect(composeMessage(attachments, "  ")).toBe("a\nb");
  });

  it("omits separators when one or both parts are empty", () => {
    expect(composeMessage([], " ask ")).toBe("ask");
    expect(composeMessage([{ text: "  " }], " ask ")).toBe("ask");
    expect(composeMessage([], " \n ")).toBe("");
  });
});
