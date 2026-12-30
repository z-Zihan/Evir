import * as vscode from "vscode";
import { AgentRunner, type AgentRunnerRunOptions, type AgentResult } from "./agent-runner";
import type { Session } from "./conversation-store";
import { strings, type Strings } from "./localization";
import type { ProviderClient, ProviderTurn } from "./provider-client";
import { loadRules } from "./rules";
import { createSharedToolRuntime, type SharedToolRuntime } from "./shared-tools";
import { SkillStore } from "./skills";
import { SUBAGENT_TOOL_NAME, subagentToolDefinition } from "./subagent";
import type { ConversationMode, ProviderConfig } from "./types";
import { ViewAgentAccess } from "./view-agent-access";
import { readSettings, type ViewOutput, type ViewStores } from "./view-state";
import { activityMessage, modelOptions, turnOutcome } from "./view-turn-messages";
import type { TokenBreakdown } from "../../../src/core/usage/types";

interface Credentials {
  config: ProviderConfig;
  apiKey: string;
}

interface Turn {
  runSessionId: string | undefined;
  assistantId: string;
  signal: AbortSignal;
  text: Strings;
}

interface TurnRequest {
  input: string;
  mode: ConversationMode;
  credentials: Credentials;
  history: AgentRunnerRunOptions["history"];
}

/** A single run lock and usage queue serve both views, even across conversation switches. */
export class ViewTurn {
  private readonly access: ViewAgentAccess;
  private readonly agentRunner: AgentRunner;
  private lastSharedRuntime: SharedToolRuntime | undefined;
  private controller: AbortController | undefined;
  private usageWrites: Promise<void> = Promise.resolve();

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly stores: ViewStores,
    private readonly providerClient: ProviderClient,
    private readonly output: ViewOutput,
    private readonly openConfiguration: () => Promise<void>,
  ) {
    this.access = new ViewAgentAccess(context, output.post);
    // Tools come from the shared Evir tool set per run (see createSharedToolRuntime), so the
    // runner has no static WorkspaceTools here.
    this.agentRunner = new AgentRunner(this.providerClient, { list: () => [] });
  }

  get running(): boolean {
    return Boolean(this.controller);
  }

  stop(): void {
    this.controller?.abort();
    this.access.cancelApprovals();
  }

  resolveApproval(requestId: string, approved: boolean): void {
    this.access.resolveApproval(requestId, approved);
  }

  async send(input: string, mode: ConversationMode): Promise<void> {
    // Take the run lock synchronously, before any await: two views (sidebar + editor tab)
    // or a double click must not both pass the check and start parallel runs.
    if (this.controller) return;
    const controller = new AbortController();
    this.controller = controller;
    const release = async () => {
      if (this.controller === controller) this.controller = undefined;
      await vscode.commands.executeCommand("setContext", "evir.isRunning", false);
    };
    try {
      await this.runTurn(input, mode, controller);
    } finally {
      await release();
      // release() cleared the controller, so this state carries running=false (the settled
      // state pushed inside runTurn still saw the controller and reported running=true).
      await this.output.sendState();
    }
  }

  private async credentials(): Promise<Credentials | undefined> {
    await this.stores.providerStore.whenReady();
    const config = this.stores.providerStore.getConfig();
    const apiKey = await this.stores.providerStore.getApiKey();
    if (!config) return undefined;
    if (!apiKey && config.protocolId !== "ollama-native") return undefined;
    return { config, apiKey: apiKey ?? "local" };
  }

  private appendUserMessage(input: string, mode: ConversationMode): Promise<Session | undefined> {
    const userMessage = {
      id: crypto.randomUUID(),
      role: "user" as const,
      content: input,
      createdAt: Date.now(),
    };
    return this.stores.conversationStore.append(userMessage, {
      mode,
      ...(this.stores.providerStore.activeProfileId
        ? { profileId: this.stores.providerStore.activeProfileId }
        : {}),
    });
  }

  private async runTurn(
    input: string,
    mode: ConversationMode,
    controller: AbortController,
  ): Promise<void> {
    const text = strings();
    const credentials = await this.credentials();
    if (!credentials) {
      await this.output.notice("error", text.missingProvider);
      await this.openConfiguration();
      return;
    }
    if ((mode === "agent" || mode === "plan") && !this.access.agentAvailable(credentials.config)) {
      if (!this.access.agentEligible(credentials.config)) {
        await this.output.notice("warning", text.noWorkspace);
        return;
      }
      if (!(await this.access.requestAgentConsent(credentials.config))) {
        await this.output.notice("info", text.agentConsentDeclined);
        return;
      }
    }

    const runSession = await this.appendUserMessage(input, mode);
    // Snapshot everything this run belongs to. The user may switch conversations or
    // models while the model is answering; the run keeps its own history and credentials.
    const runSessionId = runSession?.id;
    const history = (this.stores.conversationStore.get(runSessionId ?? "")?.messages ?? []).map(
      ({ role, content }) => ({ role, content }),
    );
    await vscode.commands.executeCommand("setContext", "evir.isRunning", true);
    await this.output.sendState(mode);
    const assistantId = crypto.randomUUID();
    await this.output.post({
      type: "stream-start",
      messageId: assistantId,
      ...(runSessionId ? { sessionId: runSessionId } : {}),
    });
    await this.streamTurn(
      { runSessionId, assistantId, signal: controller.signal, text },
      { input, mode, credentials, history },
    );
  }

  private createRuntime({ runSessionId, assistantId }: Turn) {
    // The desktop's tool set, running on the VS Code workspace (shared read/write/patch/
    // search/git/snapshot tools + command risk classifier). One runtime per run.
    const runPermission =
      this.stores.conversationStore.get(runSessionId ?? "")?.permission ??
      this.stores.conversationStore.pendingPermission() ??
      "ask-each";
    const shared = createSharedToolRuntime({
      permission: runPermission,
      snapshotsRoot: this.context.globalStorageUri,
      runId: `run-${assistantId}`,
    });
    this.lastSharedRuntime = shared;
    return { shared, runPermission };
  }

  private streamDelta({ runSessionId, assistantId }: Turn, content: string): Thenable<boolean> {
    return this.output.post({
      type: "stream-delta",
      messageId: assistantId,
      content,
      ...(runSessionId ? { sessionId: runSessionId } : {}),
    });
  }

  private streamAsk(
    { credentials, history }: TurnRequest,
    signal: AbortSignal,
    onDelta: (content: string) => void,
  ): Promise<ProviderTurn> {
    return this.providerClient.stream(
      credentials.config,
      credentials.apiKey,
      history,
      undefined,
      signal,
      onDelta,
      modelOptions(credentials.config),
    );
  }

  private async streamTurn(turn: Turn, request: TurnRequest): Promise<void> {
    const { signal, runSessionId } = turn;
    const { input, mode, credentials, history } = request;
    let activitySeq = 0;
    const onDelta = (content: string) => void this.streamDelta(turn, content);
    try {
      const { shared, runPermission } = this.createRuntime(turn);
      if (mode === "agent") {
        // MCP servers start lazily on the first Agent run that can use tools.
        await this.stores.mcp.activateAll();
      }
      const result =
        mode !== "ask"
          ? await this.agentRunner.run({
              config: credentials.config,
              apiKey: credentials.apiKey,
              history,
              workspaceNames: (vscode.workspace.workspaceFolders ?? []).map(
                (folder) => folder.name,
              ),
              mode,
              autoApprove: readSettings().autoApprove,
              rules: await loadRules(),
              skills: SkillStore.instruction(await this.stores.skills.route(input)),
              signal,
              onDelta,
              requestApproval: (request) => this.access.requestApproval(request, signal),
              permission: runPermission,
              tools: [
                ...shared.tools,
                ...(mode === "agent"
                  ? [
                      {
                        name: SUBAGENT_TOOL_NAME,
                        description: subagentToolDefinition().description,
                        risk: "read" as const,
                        parameters: subagentToolDefinition().parameters,
                        execute: () =>
                          Promise.reject(
                            new Error("The agent tool must be dispatched by the AgentRunner."),
                          ),
                      },
                    ]
                  : []),
                ...this.stores.mcp.tools(),
              ],
              maxSteps: readSettings().maxSteps,
              modelOptions: modelOptions(credentials.config),
              onUsage: (usage) => void this.recordUsage(runSessionId, usage),
              onEvent: (event) => void this.output.post(activityMessage(event, ++activitySeq)),
            })
          : await this.streamAsk(request, signal, onDelta);
      await this.finishTurn(turn, mode, result);
    } catch (error) {
      await this.failTurn(turn, error);
    }
  }

  private async finishTurn(
    turn: Turn,
    mode: ConversationMode,
    result: AgentResult | ProviderTurn,
  ): Promise<void> {
    const { runSessionId, assistantId, signal, text } = turn;
    // Ask is a single provider call; Agent/Plan already reported each call via onUsage.
    if (mode === "ask" && "usage" in result && result.usage) {
      void this.recordUsage(runSessionId, result.usage);
    }
    // The settled state below must already carry this run's counts.
    await this.usageWrites;
    const { status, finalContent, error, unresolved } = turnOutcome(
      result,
      signal.aborted,
      text.stopped,
    );
    await this.streamDelta(turn, finalContent);
    await this.stores.conversationStore.append(
      {
        id: assistantId,
        role: "assistant",
        content: finalContent,
        createdAt: Date.now(),
      },
      runSessionId ? { sessionId: runSessionId } : undefined,
    );
    await this.output.post({
      type: "stream-end",
      messageId: assistantId,
      status,
      ...(runSessionId ? { sessionId: runSessionId } : {}),
    });
    if (error && !signal.aborted) await this.output.notice("error", error);
    if (unresolved.length && !signal.aborted) {
      await this.output.notice(
        "warning",
        text.incompleteRun.replace("{tools}", [...new Set(unresolved)].join(", ")),
      );
    }
    if (signal.aborted) await this.output.notice("info", text.stopped);
    // The reply is persisted; push the settled state so the webview leaves its running state
    // with the final transcript (stream-end alone only carries the id).
    await this.output.sendState();
  }

  private async failTurn(turn: Turn, error: unknown): Promise<void> {
    const { runSessionId, assistantId, signal, text } = turn;
    const stopped = signal.aborted;
    await this.usageWrites;
    await this.output.post({
      type: "stream-end",
      messageId: assistantId,
      status: stopped ? "stopped" : "error",
      ...(runSessionId ? { sessionId: runSessionId } : {}),
    });
    if (stopped) await this.output.notice("info", text.stopped);
    else throw error;
    await this.output.sendState();
  }

  /**
   * Counts one finished model call toward its conversation (if it still exists) and the
   * all-time total. Writes are chained so calls of one run land in order.
   */
  private recordUsage(sessionId: string | undefined, usage: TokenBreakdown): Promise<void> {
    this.usageWrites = this.usageWrites
      .then(() => {
        const live = this.stores.conversationStore.list().map((session) => session.id);
        const target = sessionId && live.includes(sessionId) ? sessionId : undefined;
        return this.stores.usage.record(usage, target, live);
      })
      .catch(() => undefined);
    return this.usageWrites;
  }
}
