import {
  blockingUnknowns,
  answerClarifications,
  TaskIntakeService,
} from "../../core/orchestration/task-intake";
import {
  confirmPlan,
  createPlan,
  createPlannedGraph,
  type PlanGeneratorPort,
} from "../../core/orchestration/planner";
import { validatePlanGraph, validatePlanRevision } from "../../core/orchestration/plan-validator";
import { createRunEvent, OrchestrationRepository } from "../../core/orchestration/repository";
import type { OrchestrationSnapshot, PlanGraph, RunEventV1 } from "../../core/orchestration/types";
import type { EvirRuntime } from "../../runtime/types";
import { useOrchestrationStore } from "./orchestration-store";
import type { TaskIntakeAnalyzerPort } from "../../core/orchestration/task-intake";
import { cancelOrchestration, pauseOrchestration } from "./run-orchestrated-agent";
import { runBindingForConversation } from "../chat/run-context";
import { logger } from "../../core/logging/logger";

function targetSnapshot(conversationId?: string | null) {
  const state = useOrchestrationStore.getState();
  return conversationId ? state.snapshotFor(conversationId) : state.current;
}

export type PreparationResult =
  "not-applicable" | "cancelled" | "blocked" | "clarification" | "confirmation" | "ready";

const cancelledPreparations = new Set<string>();

export function cancelTaskPreparation(conversationId: string): void {
  cancelledPreparations.add(conversationId);
  useOrchestrationStore.getState().clearPreparing(conversationId);
}

async function persist(
  repository: OrchestrationRepository,
  snapshot: OrchestrationSnapshot,
  privateSession: boolean,
  events: RunEventV1[],
): Promise<void> {
  if (privateSession) return;
  await repository.persistSnapshot(snapshot, events);
}

function workflowIds(runtime: EvirRuntime): Set<string> {
  return new Set(runtime.workflowRegistry?.list().map(({ id }) => id) ?? []);
}

function assertPlan(plan: PlanGraph, runtime: EvirRuntime, requireVerification = false): void {
  const validation = validatePlanGraph(plan, {
    capabilities: runtime.capabilities,
    workflowIds: workflowIds(runtime),
    ...(runtime.workflowRegistry ? { workflows: runtime.workflowRegistry.list() } : {}),
    requireVerification,
  });
  if (!validation.valid)
    throw new Error(`Invalid orchestration plan: ${validation.errors.join(", ")}`);
}

async function buildValidatedPlan(
  brief: OrchestrationSnapshot["brief"],
  workspace: string | null,
  runtime: EvirRuntime,
  planner?: PlanGeneratorPort,
): Promise<PlanGraph> {
  const generated = await createPlannedGraph(brief, workspace, planner);
  try {
    assertPlan(generated, runtime, brief.goalKind !== "answer");
    const allowed = new Set(["chat", ...brief.requiredCapabilities]);
    if (
      generated.nodes.some((node) =>
        node.requiredCapabilities.some((capability) => !allowed.has(capability)),
      )
    ) {
      throw new Error("Generated plan expanded task capabilities");
    }
    return generated;
  } catch {
    const fallback = createPlan(brief, workspace);
    assertPlan(fallback, runtime, brief.goalKind !== "answer");
    return fallback;
  }
}

export async function prepareTask(input: {
  objective: string;
  conversationId: string;
  runtime: EvirRuntime;
  privateSession: boolean;
  analyzer?: TaskIntakeAnalyzerPort;
  planner?: PlanGeneratorPort;
  doneWhen?: string[];
  actionId?: string;
}): Promise<PreparationResult> {
  if (input.runtime.target !== "desktop") return "not-applicable";
  const startedAt = Date.now();
  const runId = crypto.randomUUID();
  logger.bindConversationCorrelation(input.conversationId, {
    runId,
    ...(input.actionId ? { actionId: input.actionId } : {}),
  });
  logger.info("agent", "orchestration.intake-started", {
    runId,
    conversationId: input.conversationId,
  });
  useOrchestrationStore.getState().setPreparing({
    conversationId: input.conversationId,
    objective: input.objective,
    stage: "intake",
    startedAt: Date.now(),
  });
  try {
    cancelledPreparations.delete(input.conversationId);
    const repository = new OrchestrationRepository(input.runtime.structuredStorage!);
    const start = createRunEvent("run.started", runId, input.conversationId, "Task intake started");
    const binding = await runBindingForConversation(input.conversationId).catch(() => null);
    const workspacePath = binding?.root ?? input.runtime.getWorkspaceRoot?.() ?? null;
    const brief = await new TaskIntakeService(input.analyzer).createBrief({
      runId,
      conversationId: input.conversationId,
      objective: input.objective,
      workspacePath,
    });
    const briefWithDoneWhen =
      input.doneWhen && input.doneWhen.length > 0 ? { ...brief, doneWhen: input.doneWhen } : brief;
    logger.info("agent", "orchestration.intake-completed", {
      runId,
      conversationId: input.conversationId,
      goalKind: brief.goalKind,
      unknownCount: brief.unknowns.length,
      blockingQuestionCount: blockingUnknowns(brief).length,
      durationMs: Date.now() - startedAt,
    });
    const intake = createRunEvent(
      "intake.completed",
      runId,
      input.conversationId,
      "Task brief created",
    );
    if (cancelledPreparations.delete(input.conversationId)) {
      const cancelled = createRunEvent(
        "run.cancelled",
        runId,
        input.conversationId,
        "Task cancelled during intake",
      );
      const snapshot: OrchestrationSnapshot = {
        runId,
        conversationId: input.conversationId,
        phase: "finished",
        brief: briefWithDoneWhen,
        assignments: [],
        events: [start, intake, cancelled],
      };
      await persist(repository, snapshot, input.privateSession, snapshot.events);
      useOrchestrationStore.getState().setCurrent(snapshot);
      useOrchestrationStore.getState().setPreparing(null);
      return "cancelled";
    }
    const blocking = blockingUnknowns(brief);
    if (blocking.length > 0) {
      logger.info("agent", "orchestration.clarification-requested", {
        runId,
        conversationId: input.conversationId,
        questionCount: blocking.length,
        clarificationRound: brief.clarificationRound,
        durationMs: Date.now() - startedAt,
      });
      const clarification = createRunEvent(
        "clarification.requested",
        runId,
        input.conversationId,
        `${blocking.length} clarification questions required`,
      );
      const snapshot: OrchestrationSnapshot = {
        runId,
        conversationId: input.conversationId,
        phase: "clarification",
        brief: briefWithDoneWhen,
        assignments: [],
        events: [start, intake, clarification],
      };
      await persist(repository, snapshot, input.privateSession, snapshot.events);
      useOrchestrationStore.getState().setCurrent(snapshot);
      useOrchestrationStore.getState().setPreparing(null);
      return "clarification";
    }
    useOrchestrationStore.getState().setPreparationStage(input.conversationId, "planning");
    const plan = await buildValidatedPlan(
      brief,
      input.runtime.getWorkspaceRoot?.() ?? null,
      input.runtime,
      input.planner,
    );
    logger.bindConversationCorrelation(input.conversationId, { runId, planId: plan.id });
    // Stop during planning aborts the planner stream; buildValidatedPlan then
    // returns its deterministic fallback. Honour the cancellation here so a
    // user-stopped task never proceeds to execution.
    if (cancelledPreparations.delete(input.conversationId)) {
      const cancelled = createRunEvent(
        "run.cancelled",
        runId,
        input.conversationId,
        "Task cancelled during planning",
      );
      const snapshot: OrchestrationSnapshot = {
        runId,
        conversationId: input.conversationId,
        phase: "finished",
        brief: briefWithDoneWhen,
        assignments: [],
        events: [start, intake, cancelled],
      };
      await persist(repository, snapshot, input.privateSession, snapshot.events);
      useOrchestrationStore.getState().setCurrent(snapshot);
      useOrchestrationStore.getState().setPreparing(null);
      return "cancelled";
    }
    const planEvent = createRunEvent(
      "plan.created",
      runId,
      input.conversationId,
      "Execution plan created",
    );
    const phase = plan.requiresConfirmation ? "confirmation" : "execution";
    logger.info("agent", "orchestration.plan-created", {
      runId,
      planId: plan.id,
      conversationId: input.conversationId,
      nodeCount: plan.nodes.length,
      requiresConfirmation: plan.requiresConfirmation,
      durationMs: Date.now() - startedAt,
    });
    const snapshot: OrchestrationSnapshot = {
      runId,
      conversationId: input.conversationId,
      phase,
      brief: briefWithDoneWhen,
      plan,
      assignments: [],
      events: [start, intake, planEvent],
    };
    await persist(repository, snapshot, input.privateSession, snapshot.events);
    useOrchestrationStore.getState().setCurrent(snapshot);
    useOrchestrationStore.getState().setPreparing(null);
    return plan.requiresConfirmation ? "confirmation" : "ready";
  } catch (error) {
    logger.error("agent", "orchestration.preparation-failed", {
      runId,
      conversationId: input.conversationId,
      errorType: error instanceof Error ? error.name : "unknown",
      durationMs: Date.now() - startedAt,
    });
    throw error;
  } finally {
    const preparing = useOrchestrationStore.getState().preparing;
    if (preparing?.conversationId === input.conversationId) {
      useOrchestrationStore.getState().setPreparing(null);
    }
  }
}

export async function submitClarifications(
  answers: Readonly<Record<string, string>>,
  runtime: EvirRuntime,
  privateSession: boolean,
  planner?: PlanGeneratorPort,
  conversationId?: string,
): Promise<PreparationResult> {
  const current = targetSnapshot(conversationId);
  if (!current || current.phase !== "clarification") return "not-applicable";
  // Claim the clarification slot synchronously: rapid re-clicks each read
  // phase === "clarification" before the first submission finishes and would
  // run the whole plan pipeline in parallel (RC battery: 12 clicks in 3s
  // produced 4 duplicate plan-created events). Moving the phase first also
  // unmounts the form, so later clicks have no button to hit.
  useOrchestrationStore.getState().setCurrent({ ...current, phase: "planning" });
  const startedAt = Date.now();
  let brief = answerClarifications(current.brief, answers);
  const workspace = runtime.getWorkspaceRoot?.() ?? null;
  if (workspace) {
    brief = {
      ...brief,
      unknowns: brief.unknowns.map((unknown) =>
        unknown.impact === "permission" && !unknown.answer
          ? { ...unknown, answer: workspace }
          : unknown,
      ),
    };
  }
  const answered = createRunEvent(
    "clarification.answered",
    current.runId,
    current.conversationId,
    "Clarification answers recorded",
  );
  const unresolved = blockingUnknowns(brief);
  logger.info("agent", "orchestration.clarification-answered", {
    runId: current.runId,
    conversationId: current.conversationId,
    answerCount: Object.keys(answers).length,
    unresolvedCount: unresolved.length,
    clarificationRound: brief.clarificationRound,
  });
  const repository = new OrchestrationRepository(runtime.structuredStorage!);
  if (unresolved.length > 0) {
    if (brief.clarificationRound >= 2) {
      logger.warn("agent", "orchestration.clarification-exhausted", {
        runId: current.runId,
        conversationId: current.conversationId,
        unresolvedCount: unresolved.length,
        clarificationRound: brief.clarificationRound,
        durationMs: Date.now() - startedAt,
      });
      const blocked = createRunEvent(
        "run.paused",
        current.runId,
        current.conversationId,
        "Task blocked after two clarification rounds",
        { data: { reason: "clarification-exhausted" } },
      );
      const next: OrchestrationSnapshot = {
        ...current,
        phase: "blocked",
        brief,
        events: [...current.events, answered, blocked],
      };
      await persist(repository, next, privateSession, [answered, blocked]);
      useOrchestrationStore.getState().setCurrent(next);
      return "blocked";
    }
    const requested = createRunEvent(
      "clarification.requested",
      current.runId,
      current.conversationId,
      "Further clarification required",
    );
    logger.info("agent", "orchestration.clarification-requested", {
      runId: current.runId,
      conversationId: current.conversationId,
      questionCount: unresolved.length,
      clarificationRound: brief.clarificationRound,
      durationMs: Date.now() - startedAt,
    });
    const next = { ...current, brief, events: [...current.events, answered, requested] };
    await persist(repository, next, privateSession, [answered, requested]);
    useOrchestrationStore.getState().setCurrent(next);
    return "clarification";
  }
  let plan;
  try {
    plan = await buildValidatedPlan(brief, workspace, runtime, planner);
  } catch (error) {
    // Plan generation failed after the slot was claimed — put the form back
    // so the user can retry instead of being stuck on the planning phase.
    logger.error("agent", "orchestration.plan-generation-failed", {
      runId: current.runId,
      conversationId: current.conversationId,
      error: error instanceof Error ? error.message : String(error),
    });
    useOrchestrationStore
      .getState()
      .setCurrent({ ...current, brief, events: [...current.events, answered] });
    return "clarification";
  }
  const created = createRunEvent(
    "plan.created",
    current.runId,
    current.conversationId,
    "Execution plan created",
  );
  logger.info("agent", "orchestration.plan-created", {
    runId: current.runId,
    conversationId: current.conversationId,
    nodeCount: plan.nodes.length,
    requiresConfirmation: plan.requiresConfirmation,
    durationMs: Date.now() - startedAt,
  });
  const next: OrchestrationSnapshot = {
    ...current,
    phase: plan.requiresConfirmation ? "confirmation" : "execution",
    brief,
    plan,
    events: [...current.events, answered, created],
  };
  await persist(repository, next, privateSession, [answered, created]);
  useOrchestrationStore.getState().setCurrent(next);
  return plan.requiresConfirmation ? "confirmation" : "ready";
}

export async function approveCurrentPlan(
  runtime: EvirRuntime,
  privateSession: boolean,
  conversationId?: string,
): Promise<boolean> {
  const current = targetSnapshot(conversationId);
  // "paused" runs still waiting on the plan-level approval node must accept
  // the confirmation too — otherwise the approve node deadlocks with no UI
  // able to unblock it (seen in the RC Feature battery follow-up run).
  if (!current?.plan || !["confirmation", "paused"].includes(current.phase)) return false;
  const plan = confirmPlan(current.plan);
  const event = createRunEvent(
    "plan.confirmed",
    current.runId,
    current.conversationId,
    "Plan confirmed",
  );
  const next = {
    ...current,
    phase: "execution" as const,
    plan,
    events: [...current.events, event],
  };
  // Flip the in-memory phase before the async persist: a rapid second click
  // on "confirm and start" would otherwise pass the phase guard above and
  // schedule the run twice.
  useOrchestrationStore.getState().setCurrent(next);
  if (!privateSession) {
    const repository = new OrchestrationRepository(runtime.structuredStorage!);
    await repository.persistPlanWithEvents(plan, [event]);
  }
  logger.info("agent", "orchestration.plan-confirmed", {
    runId: current.runId,
    conversationId: current.conversationId,
    nodeCount: plan.nodes.length,
  });
  return true;
}

export async function reviseCurrentPlan(
  nodeId: string,
  objective: string,
  runtime: EvirRuntime,
  privateSession: boolean,
  conversationId?: string,
): Promise<boolean> {
  const current = targetSnapshot(conversationId);
  if (!current?.plan || !["confirmation", "paused"].includes(current.phase) || !objective.trim())
    return false;
  const plan: PlanGraph = {
    ...current.plan,
    revision: current.plan.revision + 1,
    nodes: current.plan.nodes.map((node) =>
      node.id === nodeId && node.status !== "running"
        ? { ...node, objective: objective.trim() }
        : node,
    ),
    updatedAt: Date.now(),
  };
  assertPlan(plan, runtime, current.brief.goalKind !== "answer");
  const revision = validatePlanRevision(current.plan, plan);
  if (!revision.valid) throw new Error(`Invalid plan revision: ${revision.errors.join(", ")}`);
  const event = createRunEvent(
    "plan.revised",
    current.runId,
    current.conversationId,
    "Plan revised",
  );
  const next = { ...current, plan, events: [...current.events, event] };
  if (!privateSession) {
    const repository = new OrchestrationRepository(runtime.structuredStorage!);
    await repository.persistPlanWithEvents(plan, [event]);
  }
  useOrchestrationStore.getState().setCurrent(next);
  return true;
}

export async function markExecutionStarted(
  runtime: EvirRuntime,
  privateSession: boolean,
  conversationId?: string,
): Promise<void> {
  const current = targetSnapshot(conversationId);
  if (!current?.plan) return;
  const plan = { ...current.plan, status: "running" as const, updatedAt: Date.now() };
  const next = { ...current, phase: "execution" as const, plan };
  if (!privateSession)
    await new OrchestrationRepository(runtime.structuredStorage!).persistPlan(plan);
  useOrchestrationStore.getState().setCurrent(next);
}

export async function markExecutionFinished(
  runtime: EvirRuntime,
  privateSession: boolean,
  outcome: "completed" | "partial" | "failed" | "cancelled",
  conversationId?: string,
): Promise<void> {
  const current = targetSnapshot(conversationId);
  if (!current?.plan) return;
  const type =
    outcome === "completed"
      ? "run.completed"
      : outcome === "partial"
        ? "run.partial"
        : outcome === "failed"
          ? "run.failed"
          : "run.cancelled";
  const plan = {
    ...current.plan,
    status: outcome,
    nodes: current.plan.nodes.map((node) =>
      node.status === "completed"
        ? node
        : {
            ...node,
            status:
              outcome === "completed"
                ? ("completed" as const)
                : outcome === "cancelled"
                  ? ("cancelled" as const)
                  : ("failed" as const),
          },
    ),
    updatedAt: Date.now(),
  };
  const event = createRunEvent(type, current.runId, current.conversationId, `Run ${outcome}`);
  const next = { ...current, phase: "finished" as const, plan, events: [...current.events, event] };
  if (!privateSession) {
    const repository = new OrchestrationRepository(runtime.structuredStorage!);
    await repository.persistPlanWithEvents(plan, [event]);
  }
  useOrchestrationStore.getState().setCurrent(next);
}

export async function cancelCurrentRun(
  runtime: EvirRuntime,
  privateSession: boolean,
  conversationId?: string,
): Promise<void> {
  const runId = targetSnapshot(conversationId)?.runId;
  const schedulerCancelled = runId ? cancelOrchestration(runId) : false;
  try {
    if (runId && !privateSession && runtime.structuredStorage) {
      const storage = runtime.structuredStorage;
      const pending = await storage.query<{
        id: string;
        runId: string;
        status: string;
        updatedAt: number;
      }>("approvals", { runId, status: "pending" });
      if (pending.length > 0) {
        const now = Date.now();
        await storage.apply(
          pending.map((approval) => ({
            type: "write" as const,
            entity: "approvals" as const,
            id: approval.id,
            data: { ...approval, status: "cancelled", updatedAt: now },
          })),
        );
      }
    }
  } finally {
    if (!runId || !schedulerCancelled) {
      await markExecutionFinished(runtime, privateSession, "cancelled", conversationId);
    }
  }
}

export function pauseCurrentRun(conversationId?: string): boolean {
  const runId = targetSnapshot(conversationId)?.runId;
  return runId ? pauseOrchestration(runId) : false;
}

export async function resumeCurrentRun(
  runtime: EvirRuntime,
  privateSession: boolean,
  conversationId?: string,
): Promise<boolean> {
  const current = targetSnapshot(conversationId);
  if (!current?.plan || current.phase !== "paused") return false;
  const event = createRunEvent(
    "run.resumed",
    current.runId,
    current.conversationId,
    "Run resumed at a safe node boundary",
  );
  const plan: PlanGraph = { ...current.plan, status: "ready", updatedAt: Date.now() };
  // Claim the slot synchronously (rapid double-click guard, same as the
  // clarification submit) before the async persistence and stream kickoff.
  useOrchestrationStore.getState().setCurrent({
    ...current,
    phase: "execution",
    plan,
    events: [...current.events, event],
  });
  if (!privateSession) {
    const repository = new OrchestrationRepository(runtime.structuredStorage!);
    await repository.persistPlanWithEvents(plan, [event]);
  }
  return true;
}

/**
 * 失败/取消后的重试：保留已完成节点，把其余节点按依赖重置为 ready/pending，
 * 计划回到 ready 并继续执行。高风险节点仍会逐次触发审批。
 */
export async function retryCurrentRun(
  runtime: EvirRuntime,
  privateSession: boolean,
  conversationId?: string,
): Promise<boolean> {
  const current = targetSnapshot(conversationId);
  if (!current?.plan || current.phase !== "finished") return false;
  if (current.plan.status === "completed") return false;
  const completedIds = new Set(
    current.plan.nodes.filter(({ status }) => status === "completed").map(({ id }) => id),
  );
  const nodes = current.plan.nodes.map((node) =>
    completedIds.has(node.id)
      ? node
      : {
          ...node,
          status: node.dependencies.every((dependency) => completedIds.has(dependency))
            ? ("ready" as const)
            : ("pending" as const),
        },
  );
  const event = createRunEvent(
    "node.ready",
    current.runId,
    current.conversationId,
    "Run retried from unfinished nodes",
  );
  const plan: PlanGraph = {
    ...current.plan,
    nodes,
    status: "ready",
    updatedAt: Date.now(),
  };
  // Claim the slot synchronously (rapid double-click guard) before persisting.
  useOrchestrationStore.getState().setCurrent({
    ...current,
    phase: "execution",
    plan,
    events: [...current.events, event],
  });
  if (!privateSession) {
    const repository = new OrchestrationRepository(runtime.structuredStorage!);
    await repository.persistPlanWithEvents(plan, [event]);
  }
  return true;
}

export async function resolveCurrentApprovalNode(
  runtime: EvirRuntime,
  privateSession: boolean,
  nodeId: string,
  outcome: "completed" | "failed",
  summary: string,
  conversationId?: string,
): Promise<boolean> {
  const current = targetSnapshot(conversationId);
  const blocked = current?.plan?.nodes.find(
    ({ id, status }) => id === nodeId && status === "blocked",
  );
  if (!current?.plan || !blocked) return false;
  const event = createRunEvent(
    outcome === "completed" ? "tool.completed" : "node.failed",
    current.runId,
    current.conversationId,
    summary,
    { nodeId: blocked.id },
  );
  const plan: PlanGraph = {
    ...current.plan,
    status: "ready",
    nodes: current.plan.nodes.map((node) =>
      node.id === blocked.id ? { ...node, status: outcome } : node,
    ),
    updatedAt: Date.now(),
  };
  const assignments = current.assignments.map((assignment) =>
    assignment.nodeId === blocked.id && assignment.status === "blocked"
      ? { ...assignment, status: outcome, updatedAt: Date.now() }
      : assignment,
  );
  if (!privateSession) {
    const repository = new OrchestrationRepository(runtime.structuredStorage!);
    await repository.persistSnapshot({ ...current, plan, assignments }, [event]);
  }
  useOrchestrationStore.getState().setCurrent({
    ...current,
    plan,
    assignments,
    phase: "execution",
    events: [...current.events, event],
  });
  return true;
}
