import {
  CommandId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  sameModelSelection,
  type OrchestrationV2Command,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
  type ServerProviderUsageLimits,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type * as ProjectionStore from "./ProjectionStore.ts";

export const hasAvailableCapacity = (limits: ServerProviderUsageLimits) =>
  limits.unavailable === undefined &&
  limits.windows.length > 0 &&
  limits.windows.every((window) => window.usedPercent < 100);

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;

export const SIDEKICK_FALLBACK_NOTE =
  "Par3 continues this task in the same thread on the next picked model that has usage left, and reports again. Wait for that result before redoing the work; if none arrives, no model was available.";

/** Delegated threads that run the parent's sidekick or a model of the sidekick chain. */
export const isSidekickModel = (
  chain: ReadonlyArray<ModelSelection>,
  parent: Pick<OrchestrationV2AppThread, "sidekickModelSelection">,
  model: ModelSelection,
) =>
  chain.some((entry) => sameModelSelection(entry, model)) ||
  (parent.sidekickModelSelection != null &&
    sameModelSelection(parent.sidekickModelSelection, model));

const FALLBACK_PREFIX = "sidekick-fallback:";

/** A run and the runs it took over from, so a replacement model does not get a fresh budget. */
export function sidekickRunChain(
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "userMessageId">>,
  run: Pick<OrchestrationV2Run, "id" | "userMessageId">,
): ReadonlySet<OrchestrationV2Run["id"]> {
  const chain = new Set([run.id]);
  let current = run;
  while (current.userMessageId.startsWith(FALLBACK_PREFIX)) {
    const previous = runs.find(
      (other) => `${FALLBACK_PREFIX}${other.id}` === current.userMessageId,
    );
    if (previous === undefined || chain.has(previous.id)) break;
    chain.add(previous.id);
    current = previous;
  }
  return chain;
}

/**
 * Whether the parent may get a failed sidekick back: it was not stopped (by a limit or
 * by the user), and reviving the task stays within its running-task limit.
 */
export function parentAllowsSidekickFallback(
  parent: {
    readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "ordinal" | "status">>;
    readonly subagents: ReadonlyArray<Pick<OrchestrationV2Subagent, "origin" | "status">>;
  },
  maxRunning: number,
) {
  const latest = parent.runs.reduce<(typeof parent.runs)[number] | undefined>(
    (found, run) => (found === undefined || run.ordinal > found.ordinal ? run : found),
    undefined,
  );
  if (latest?.status === "interrupted" || latest?.status === "cancelled") return false;
  if (maxRunning <= 0) return true;
  const running = parent.subagents.filter(
    (task) =>
      task.origin === "app_owned" && ["pending", "running", "waiting"].includes(task.status),
  );
  return running.length < maxRunning;
}

export function sidekickFallbackCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  previous: ModelSelection,
  modelSelection: ModelSelection,
): OrchestrationV2Command | null {
  if (!thread.latestRunId) return null;
  const id = `${FALLBACK_PREFIX}${thread.latestRunId}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(id),
    messageId: MessageId.make(id),
    threadId: thread.id,
    sidekickFallbackOfRunId: thread.latestRunId,
    modelSelection,
    text: `${previous.model} reached its usage limit, so ${modelSelection.model} took over. Continue this task where it left off. Preserve completed work and check existing results before repeating actions.`,
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}

export function limitRecoveryCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  autoResume: boolean,
  nowMs: number,
  snooze = false,
  limits?: ServerProviderUsageLimits,
): OrchestrationV2Command | null {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null
  )
    return null;
  if (thread.scheduledTaskFallback !== undefined) {
    if (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
      return null;
    return {
      type: "message.dispatch",
      commandId: CommandId.make(`scheduled-task-fallback:${thread.latestRunId}`),
      messageId: MessageId.make(`scheduled-task-fallback:${thread.latestRunId}`),
      threadId: thread.id,
      scheduledTaskFallbackOfRunId: thread.latestRunId,
      modelSelection: thread.scheduledTaskFallback,
      text: "The automation's primary provider reached its usage limit. Continue where it left off using the configured fallback model. Preserve completed work and check existing results before repeating actions.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "server",
    };
  }
  if (!thread.usageLimitResetAt) return null;
  const resetMs = Date.parse(thread.usageLimitResetAt);
  // An already-expired window reported with a fresh failure cannot start a retry loop.
  if (
    !Number.isFinite(resetMs) ||
    resetMs <=
      DateTime.toEpochMillis(
        thread.latestRunCompletedAt ?? thread.latestRunRequestedAt ?? thread.updatedAt,
      )
  )
    return null;
  const identity = `${thread.id}:${thread.latestRunId}:${resetMs}`;
  const recovery = thread.limitRecovery;
  if (recovery?.runId !== thread.latestRunId || recovery.resetAt !== thread.usageLimitResetAt) {
    if (nowMs - resetMs > MAX_OVERDUE_ARM_MS) return null;
    // A per-thread resume of the run a refused continuation retries still applies.
    const resumes =
      autoResume ||
      (recovery?.autoResume === true && recovery.runId === thread.refusedContinuationOfRunId);
    if (!resumes && (!snooze || resetMs <= nowMs)) return null;
    return {
      type: "thread.metadata.update",
      commandId: CommandId.make(`limit-arm:${identity}`),
      threadId: thread.id,
      limitRecovery: {
        runId: thread.latestRunId,
        resetAt: thread.usageLimitResetAt,
        autoResume: resumes,
        snooze: snooze && resetMs > nowMs,
      },
    };
  }
  // A reset credit can restore capacity before the failed turn's original deadline.
  // An older snapshot must never retry a newly limited turn.
  const resetConfirmed =
    limits !== undefined &&
    hasAvailableCapacity(limits) &&
    Date.parse(limits.checkedAt) >
      DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt) &&
    Date.parse(limits.checkedAt) <= nowMs;
  const recoverySnooze =
    recovery.snooze &&
    thread.snoozedUntil != null &&
    DateTime.toEpochMillis(thread.snoozedUntil) === resetMs;
  if (
    !recovery.autoResume ||
    (resetMs > nowMs && !resetConfirmed) ||
    (thread.snoozedUntil != null &&
      DateTime.toEpochMillis(thread.snoozedUntil) > nowMs &&
      !(resetConfirmed && recoverySnooze))
  )
    return null;
  const deliveryIdentity = `${identity}:${recovery.requestId ?? "legacy"}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`limit-resume:${deliveryIdentity}`),
    messageId: MessageId.make(`limit-resume:${deliveryIdentity}`),
    threadId: thread.id,
    usageLimitContinuationOfRunId: thread.latestRunId,
    ...(resetConfirmed ? { usageLimitResetConfirmedAt: limits.checkedAt } : {}),
    ...(recovery.requestId === undefined
      ? {}
      : { usageLimitRecoveryRequestId: recovery.requestId }),
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}
