import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import {
  CommandId,
  nextSidekickInChain,
  type OrchestrationV2DomainEvent,
  type ServerProvider,
  type ServerSettings as ServerSettingsValue,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { firstUsableModel, sidekickFallbackModels } from "@t3tools/shared/usageLimits";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import { routineSpan } from "@t3tools/shared/observability";
import {
  hasAvailableCapacity,
  isSidekickModel,
  limitRecoveryCommand,
  parentAllowsSidekickFallback,
  sidekickFallbackCommand,
} from "./usageLimitRecovery.ts";

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const providers = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const due = DueHint.make();
  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  // Moves a sidekick that stopped on a usage limit to the next model the user picked.
  const fallBack = Effect.fn("UsageLimitRecoveryWorker.sidekickFallback")(function* (
    candidate: ProjectionStore.ProjectionLimitRecoveryCandidate,
    preferences: ServerSettingsValue,
    snapshots: ReadonlyArray<ServerProvider>,
    nowMs: number,
  ) {
    if (candidate.pendingRuntimeRequest !== null || candidate.archivedAt !== null) return false;
    const child = yield* threads.getThreadShell(candidate.id);
    const parentId = child?.lineage.parentThreadId;
    if (child?.lineage.relationshipToParent !== "subagent" || parentId == null) return false;
    const project = resolveProjectSettings(preferences, child.projectId).settings;
    const parent = yield* threads.getThreadShell(parentId);
    if (parent === null || !isSidekickModel(project.sidekickChain, parent, child.modelSelection))
      return false;
    const parentRecords = yield* projections.getThreadRecords(parentId, ["runs", "subagents"]);
    // Left as a candidate, so it is retried once a running task finishes.
    if (!parentAllowsSidekickFallback(parentRecords, project.sidekickMaxRunning)) return false;
    const next = firstUsableModel({
      models: sidekickFallbackModels({
        chain: project.sidekickChain,
        fallback: project.fallbackModelSelection,
        current: child.modelSelection,
      }),
      providers: snapshots,
      now: nowMs,
      settings: preferences,
      projectId: child.projectId,
    });
    if (next === null) return false;
    const command = sidekickFallbackCommand(candidate, child.modelSelection, next);
    if (command === null) return false;
    // Its own sidekick moves down the chain with it, so it never becomes its own sidekick.
    if (child.sidekickModelSelection != null) {
      yield* threads
        .dispatch({
          type: "thread.sidekick.set",
          commandId: CommandId.make(`sidekick-fallback-chain:${candidate.latestRunId}`),
          threadId: candidate.id,
          sidekickModelSelection: nextSidekickInChain(project.sidekickChain, next),
        })
        .pipe(Effect.ignore({ log: true }));
    }
    yield* threads.dispatch(command);
    return true;
  });
  let lastCapacity = "";
  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    const snapshots = yield* Effect.forEach(yield* providers.listInstances, (instance) =>
      instance.snapshot.getSnapshot.pipe(
        Effect.map((snapshot) => ({
          ...snapshot,
          instanceId: instance.instanceId,
          enabled: instance.enabled,
        })),
      ),
    );
    const availableLimits = new Map(
      snapshots.map((snapshot) => [
        snapshot.instanceId,
        snapshot.enabled ? snapshot.usageLimits : undefined,
      ]),
    );
    // Capacity coming back reaches this worker as a provider snapshot, not a domain event.
    const availableProviderInstanceIds = [...availableLimits]
      .filter(([, limits]) => limits !== undefined && hasAvailableCapacity(limits))
      .map(([id]) => id);
    const capacity = availableProviderInstanceIds.join();
    if (capacity !== lastCapacity) {
      lastCapacity = capacity;
      yield* due.invalidate;
    }
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
      availableProviderInstanceIds,
      sidekickFallbacks: true,
    });
    let acted = false;
    for (const thread of candidates) {
      if (
        yield* fallBack(thread, preferences, snapshots, nowMs).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestration-v2.sidekick-fallback.failed", {
              threadId: thread.id,
              cause,
            }).pipe(Effect.as(false)),
          ),
        )
      ) {
        acted = true;
        continue;
      }
      const command = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
        availableLimits.get(thread.providerInstanceId),
      );
      if (command === null) continue;
      acted = true;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else {
          yield* threads.dispatch(command);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, wakeAt ?? Infinity, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
