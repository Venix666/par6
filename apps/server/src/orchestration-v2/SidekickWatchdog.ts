import {
  CommandId,
  MessageId,
  type NodeId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
  type ThreadId,
} from "@t3tools/contracts";
import { reportLabel } from "@t3tools/provider-core/server/notification";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ThreadCostService from "../usage/ThreadCostService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { sidekickRunChain } from "./usageLimitRecovery.ts";

/** How long a running sidekick may show nothing before it is flagged. */
const SIDEKICK_QUIET_AFTER = Duration.minutes(10);
const CHECK_EVERY = Duration.seconds(30);

const TOOL_ITEM_TYPES: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "command_execution",
  "dynamic_tool",
  "file_change",
  "file_search",
  "web_search",
]);

/**
 * Watches running delegated (sidekick) threads: stops one that passes its step or
 * spend limit and tells its parent why, and flags one that has gone silent.
 */
export class SidekickWatchdog extends Context.Service<
  SidekickWatchdog,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly observe: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
    readonly check: () => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/SidekickWatchdog") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const threadCosts = yield* ThreadCostService.ThreadCostService;
  const running = new Set<ThreadId>();

  const observe: SidekickWatchdog["Service"]["observe"] = (event) =>
    Effect.sync(() => {
      if (event.type !== "run.created" && event.type !== "run.updated") return;
      const { status } = event.payload;
      if (status === "starting" || status === "running") running.add(event.threadId);
      else if (status !== "queued") running.delete(event.threadId);
    });

  const checkThread = Effect.fnUntraced(function* (threadId: ThreadId) {
    const child = yield* projections.getThreadRecords(threadId, ["runs", "turnItems"]);
    const { thread } = child;
    const parentThreadId = thread.lineage.parentThreadId;
    if (parentThreadId === null || thread.lineage.relationshipToParent !== "subagent") {
      running.delete(threadId);
      return;
    }
    const run = child.runs.find((run) => run.status === "starting" || run.status === "running");
    if (run === undefined) return;
    const taskId: NodeId | undefined =
      run.delegatedTaskId ??
      (thread.forkedFrom?.type === "node" ? thread.forkedFrom.nodeId : undefined);
    if (taskId === undefined) return;
    const parent = yield* projections.getThreadRecords(parentThreadId, ["subagents"], {
      subagentIds: [taskId],
    });
    const task = parent.subagents.find(
      (task) =>
        task.id === taskId && task.origin === "app_owned" && task.childThreadId === threadId,
    );
    if (task === undefined) return;

    const items = child.turnItems.filter((item) => item.runId === run.id);
    const settings = resolveProjectSettings(
      yield* serverSettings.getSettings,
      thread.projectId,
    ).settings;
    const counted = sidekickRunChain(child.runs, run);
    const steps = child.turnItems.filter(
      (item) => item.runId !== null && counted.has(item.runId) && TOOL_ITEM_TYPES.has(item.type),
    ).length;
    let limit: string | undefined;
    if (settings.sidekickMaxSteps > 0 && steps >= settings.sidekickMaxSteps) {
      limit = `its limit of ${settings.sidekickMaxSteps} tool calls`;
    } else if (settings.sidekickMaxCostUsd > 0) {
      const cost = yield* threadCosts.read({ threadId });
      if (cost.totalCostUsd >= settings.sidekickMaxCostUsd) {
        limit = `its spend limit of $${settings.sidekickMaxCostUsd} (estimated $${cost.totalCostUsd.toFixed(2)})`;
      }
    }

    if (limit !== undefined) {
      const reason = `Stopped: the sidekick reached ${limit}.`;
      yield* engine.dispatch({
        type: "thread.stop",
        commandId: CommandId.make(`server:sidekick-limit:${run.id}`),
        threadId,
        reason,
      });
      running.delete(threadId);
      if (parent.thread.archivedAt !== null || parent.thread.deletedAt !== null) return;
      const label = reportLabel(task.title?.trim() || task.prompt);
      yield* engine.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:sidekick-limit-notice:${run.id}`),
        threadId: parentThreadId,
        messageId: MessageId.make(`message:sidekick-limit:${run.id}`),
        text: `Delegated task ${task.id} was stopped because it reached ${limit}. Do not start or continue it again to get around the limit; tell the user what is left to do.`,
        notification: {
          source: { kind: "delegated_task", taskIds: [task.id], childThreadId: threadId },
          outcome: "updated",
          summary: `Sidekick${label === undefined ? "" : ` "${label}"`} stopped: reached ${limit}`,
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      });
      return;
    }

    // Waiting on a person, a command, background work or its own sidekick is not being stuck.
    const shell = yield* projections.getThreadShell(threadId);
    const busy =
      shell === null ||
      shell.pendingRuntimeRequest !== null ||
      (shell.runningSubagentCount ?? 0) > 0 ||
      (shell.pendingBackgroundTasks?.length ?? 0) > 0 ||
      items.some(
        (item) =>
          TOOL_ITEM_TYPES.has(item.type) &&
          (item.status === "pending" || item.status === "running" || item.status === "waiting"),
      );
    const lastActivity = items.reduce(
      (latest, item) => Math.max(latest, DateTime.toEpochMillis(item.updatedAt)),
      DateTime.toEpochMillis(run.startedAt ?? run.requestedAt),
    );
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const quietSince =
      !busy && now - lastActivity >= Duration.toMillis(SIDEKICK_QUIET_AFTER)
        ? DateTime.makeUnsafe(lastActivity)
        : null;
    const current = task.quietSince === undefined ? null : DateTime.toEpochMillis(task.quietSince);
    if (current === (quietSince === null ? null : lastActivity)) return;
    yield* engine.dispatch({
      type: "delegated_task.quiet",
      commandId: CommandId.make(`server:sidekick-quiet:${task.id}:${now}`),
      parentThreadId,
      taskId: task.id,
      quietSince,
    });
  });

  const check: SidekickWatchdog["Service"]["check"] = Effect.fn("SidekickWatchdog.check")(
    function* () {
      yield* Effect.forEach(
        [...running],
        (threadId) =>
          checkThread(threadId).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("checking a sidekick failed", { threadId, cause }),
            ),
          ),
        { discard: true },
      );
    },
  );

  const start: SidekickWatchdog["Service"]["start"] = Effect.fn("SidekickWatchdog.start")(
    function* () {
      yield* forkParked(
        Stream.runForEach(engine.streamReactorEvents("lifecycle"), observe).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("sidekick watchdog event stream failed", { cause }),
          ),
        ),
      );
      yield* forkParked(Effect.sleep(CHECK_EVERY).pipe(Effect.andThen(check()), Effect.forever));
    },
  );

  return SidekickWatchdog.of({ start, observe, check });
});

export const layer = Layer.effect(SidekickWatchdog, make);
