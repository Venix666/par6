import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
  type ServerProviderUsageLimits,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vite-plus/test";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapter.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import {
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import {
  limitRecoveryCommand,
  parentAllowsSidekickFallback,
  sidekickRunChain,
} from "./usageLimitRecovery.ts";

const completedAt = DateTime.makeUnsafe("2026-10-20T10:00:00.000Z");
const checkedAt = "2026-10-20T10:01:00.000Z";
const capacityNowMs = Date.parse(checkedAt);
const resetAt = "2026-10-21T10:00:00.000Z";
const capacityThread: ProjectionStore.ProjectionLimitRecoveryCandidate = {
  id: ThreadId.make("limited"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  status: "failed",
  lastErrorClass: "usage_limit",
  latestRunId: RunId.make("limited-run"),
  latestRunCompletedAt: completedAt,
  usageLimitResetAt: resetAt,
  archivedAt: null,
  settledOverride: null,
  pendingRuntimeRequest: null,
  updatedAt: completedAt,
  snoozedUntil: null,
  limitRecovery: {
    runId: RunId.make("limited-run"),
    resetAt,
    autoResume: true,
    requestId: CommandId.make("arm"),
  },
};
const capacityLimits: ServerProviderUsageLimits = {
  checkedAt,
  windows: [
    { id: "primary", kind: "session", label: "Session", usedPercent: 0 },
    { id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 20 },
  ],
};

describe("usage-limit capacity recovery", () => {
  it("continues before the original deadline after a fresh capacity read", () => {
    const command = limitRecoveryCommand(
      capacityThread,
      true,
      capacityNowMs,
      false,
      capacityLimits,
    );
    expect(command).toMatchObject({
      type: "message.dispatch",
      usageLimitContinuationOfRunId: capacityThread.latestRunId,
      usageLimitResetConfirmedAt: checkedAt,
      usageLimitRecoveryRequestId: capacityThread.limitRecovery!.requestId,
    });
    expect(
      limitRecoveryCommand(capacityThread, true, capacityNowMs + 1000, false, capacityLimits)
        ?.commandId,
    ).toBe(command?.commandId);
  });

  it.each([
    { ...capacityLimits, checkedAt: DateTime.formatIso(completedAt) },
    { ...capacityLimits, checkedAt: "2026-10-20T09:59:00.000Z" },
    { ...capacityLimits, checkedAt: "2026-10-20T10:02:00.000Z" },
    { ...capacityLimits, windows: [] },
    { ...capacityLimits, unavailable: { reason: "probeFailed" as const } },
    {
      ...capacityLimits,
      windows: [
        ...capacityLimits.windows,
        { id: "monthly", kind: "monthly" as const, label: "Monthly", usedPercent: 100 },
      ],
    },
  ])("waits when capacity is unconfirmed: %j", (snapshot) => {
    expect(limitRecoveryCommand(capacityThread, true, capacityNowMs, false, snapshot)).toBeNull();
  });

  it("honors cancellation and manual snoozes while waking a recovery snooze", () => {
    const snoozed = { ...capacityThread, snoozedUntil: DateTime.makeUnsafe(resetAt) };
    expect(limitRecoveryCommand(snoozed, true, capacityNowMs, false, capacityLimits)).toBeNull();
    expect(
      limitRecoveryCommand(
        { ...snoozed, limitRecovery: { ...capacityThread.limitRecovery!, snooze: true } },
        true,
        capacityNowMs,
        false,
        capacityLimits,
      )?.type,
    ).toBe("message.dispatch");
    expect(
      limitRecoveryCommand(
        {
          ...capacityThread,
          limitRecovery: { ...capacityThread.limitRecovery!, autoResume: false },
        },
        true,
        capacityNowMs,
        false,
        capacityLimits,
      ),
    ).toBeNull();
    expect(
      limitRecoveryCommand(
        { ...capacityThread, latestRunCompletedAt: DateTime.makeUnsafe(checkedAt) },
        true,
        capacityNowMs,
        false,
        capacityLimits,
      ),
    ).toBeNull();
  });

  it.effect("uses the destination provider snapshot in the recovery sweep", () =>
    Effect.gen(function* () {
      const startMs = Date.parse("2026-10-20T10:01:00.000Z");
      yield* TestClock.setTime(startMs);
      const now = DateTime.makeUnsafe(startMs);
      const freshLimits = { ...capacityLimits, checkedAt: DateTime.formatIso(now) };
      const commands = yield* Queue.unbounded<OrchestrationV2ServerCommand>();
      const seenAvailable = yield* Ref.make<ReadonlyArray<ReadonlyArray<ProviderInstanceId>>>([]);
      const resetIso = DateTime.formatIso(DateTime.add(now, { days: 1 }));
      const failedAt = DateTime.subtract(now, { minutes: 1 });
      const settings = {
        autoResumeLimitedThreads: true,
        snoozeLimitedThreads: false,
      };
      const provider = {
        instanceId: capacityThread.providerInstanceId,
        enabled: true,
        snapshot: { getSnapshot: Effect.succeed({ usageLimits: freshLimits }) },
      } as ProviderInstance;
      const databaseLayer = SqlitePersistence.layerMemory;
      const baseRuntime = ProviderReplayHarness.layerWithRegistry(
        { name: "usage-limit-capacity-sweep" },
        ProviderAdapterRegistry.layerFromAdapters([]),
        { databaseLayer, runEffectWorker: false, settings },
      );
      const observedProjectionStore = Layer.effect(
        ProjectionStore.ProjectionStoreV2,
        Effect.map(ProjectionStore.ProjectionStoreV2, (store) =>
          ProjectionStore.ProjectionStoreV2.of({
            ...store,
            getLimitRecoveryCandidates: (options) =>
              Ref.update(seenAvailable, (all) => [
                ...all,
                options.availableProviderInstanceIds ?? [],
              ]).pipe(Effect.andThen(store.getLimitRecoveryCandidates(options))),
          }),
        ),
      ).pipe(Layer.provide(baseRuntime));
      const observedThreads = Layer.effect(
        ThreadManagement.ThreadManagementService,
        Effect.map(ThreadManagement.ThreadManagementService, (service) =>
          ThreadManagement.ThreadManagementService.of({
            ...service,
            dispatch: (command) =>
              Queue.offer(commands, command).pipe(Effect.as({ sequence: 1, storedEvents: [] })),
          }),
        ),
      ).pipe(Layer.provide(baseRuntime));
      const instanceRegistry = Layer.effect(
        ProviderInstanceRegistry.ProviderInstanceRegistry,
        Effect.map(ProviderInstanceRegistry.ProviderInstanceRegistry, (registry) =>
          ProviderInstanceRegistry.ProviderInstanceRegistry.of({
            ...registry,
            listInstances: Effect.succeed([provider]),
          }),
        ),
      ).pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty));
      const workerDeps = Layer.mergeAll(
        baseRuntime,
        observedProjectionStore,
        observedThreads,
        instanceRegistry,
        Scheduler.layer,
        ServerSettings.layerTest(settings),
      );
      yield* Effect.gen(function* () {
        const sink = yield* EventSink.EventSinkV2;
        yield* sink.write({
          events: [
            threadCreatedEvent(
              "event:capacity-sweep:thread",
              makeThread(capacityThread.id, failedAt, {
                providerInstanceId: capacityThread.providerInstanceId,
                updatedAt: failedAt,
                limitRecovery: {
                  runId: capacityThread.latestRunId!,
                  resetAt: resetIso,
                  autoResume: true,
                  requestId: capacityThread.limitRecovery!.requestId,
                },
              }),
              failedAt,
            ),
            runEvent(
              "event:capacity-sweep:run",
              "run.created",
              makeRun(capacityThread.id, capacityThread.latestRunId!, failedAt, {
                status: "failed",
                completedAt: failedAt,
              }),
              failedAt,
            ),
            turnItemUpdatedEvent(
              "event:capacity-sweep:error",
              {
                id: TurnItemId.make("item:capacity-sweep:error"),
                threadId: capacityThread.id,
                runId: capacityThread.latestRunId!,
                nodeId: null,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 1,
                status: "failed",
                title: null,
                startedAt: failedAt,
                completedAt: failedAt,
                updatedAt: failedAt,
                type: "error",
                failure: {
                  class: "usage_limit",
                  message: "Plan limit reached.",
                  resetAt: resetIso,
                  code: "usageLimitExceeded",
                  retryable: null,
                },
              },
              failedAt,
            ),
          ],
        });
        yield* Layer.build(UsageLimitRecoveryWorker.layer);
        const dispatched = yield* Queue.take(commands);
        assert.deepEqual(yield* Ref.get(seenAvailable), [[capacityThread.providerInstanceId]]);
        expect(dispatched).toMatchObject({
          type: "message.dispatch",
          usageLimitResetConfirmedAt: freshLimits.checkedAt,
        });
      }).pipe(Effect.provide(workerDeps));
    }).pipe(Effect.scoped),
  );
});

it.effect("moves a limited sidekick to the next model that has usage left", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-10-20T10:01:00.000Z");
    yield* TestClock.setTime(startMs);
    const failedAt = DateTime.makeUnsafe(startMs - 60_000);
    const commands = yield* Queue.unbounded<OrchestrationV2ServerCommand>();
    const childId = ThreadId.make("thread:sidekick-fallback:child");
    const parentId = ThreadId.make("thread:sidekick-fallback:parent");
    const runId = RunId.make("run:sidekick-fallback");
    const instanceId = capacityThread.providerInstanceId;
    const model = (name: string) => ({ instanceId, model: name });
    const settings = { sidekickChain: [model("first"), model("used-up"), model("third")] };
    const provider = {
      instanceId,
      enabled: true,
      snapshot: {
        getSnapshot: Effect.succeed({
          installed: true,
          auth: { status: "authenticated" },
          status: "ready",
          driver: "claudeAgent",
          models: settings.sidekickChain.map((entry) => ({ slug: entry.model })),
          usageLimits: {
            checkedAt: DateTime.formatIso(failedAt),
            windows: [{ id: "weekly_used-up", usedPercent: 100, modelIds: ["used-up"] }],
          },
        }),
      },
    } as unknown as ProviderInstance;
    const baseRuntime = ProviderReplayHarness.layerWithRegistry(
      { name: "usage-limit-sidekick-fallback" },
      ProviderAdapterRegistry.layerFromAdapters([]),
      { databaseLayer: SqlitePersistence.layerMemory, runEffectWorker: false, settings },
    );
    const observedThreads = Layer.effect(
      ThreadManagement.ThreadManagementService,
      Effect.map(ThreadManagement.ThreadManagementService, (service) =>
        ThreadManagement.ThreadManagementService.of({
          ...service,
          dispatch: (command) =>
            Queue.offer(commands, command).pipe(Effect.as({ sequence: 1, storedEvents: [] })),
        }),
      ),
    ).pipe(Layer.provide(baseRuntime));
    const instanceRegistry = Layer.effect(
      ProviderInstanceRegistry.ProviderInstanceRegistry,
      Effect.map(ProviderInstanceRegistry.ProviderInstanceRegistry, (registry) =>
        ProviderInstanceRegistry.ProviderInstanceRegistry.of({
          ...registry,
          listInstances: Effect.succeed([provider]),
        }),
      ),
    ).pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty));
    const workerDeps = Layer.mergeAll(
      baseRuntime,
      observedThreads,
      instanceRegistry,
      Scheduler.layer,
      ServerSettings.layerTest(settings),
    );
    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const thread = (id: ThreadId) =>
        makeThread(id, failedAt, {
          providerInstanceId: instanceId,
          modelSelection: model("first"),
          updatedAt: failedAt,
        });
      const child = thread(childId);
      yield* sink.write({
        events: [
          threadCreatedEvent("event:sidekick-fallback:parent", thread(parentId), failedAt),
          threadCreatedEvent(
            "event:sidekick-fallback:child",
            {
              ...child,
              lineage: {
                ...child.lineage,
                relationshipToParent: "subagent",
                parentThreadId: parentId,
              },
            },
            failedAt,
          ),
          runEvent(
            "event:sidekick-fallback:run",
            "run.created",
            makeRun(childId, runId, failedAt, { status: "failed", completedAt: failedAt }),
            failedAt,
          ),
          turnItemUpdatedEvent(
            "event:sidekick-fallback:error",
            {
              id: TurnItemId.make("item:sidekick-fallback:error"),
              threadId: childId,
              runId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "failed",
              title: null,
              startedAt: failedAt,
              completedAt: failedAt,
              updatedAt: failedAt,
              type: "error",
              failure: {
                class: "usage_limit",
                message: "Plan limit reached.",
                code: null,
                retryable: null,
              },
            },
            failedAt,
          ),
        ],
      });
      yield* Layer.build(UsageLimitRecoveryWorker.layer);
      expect(yield* Queue.take(commands)).toMatchObject({
        type: "message.dispatch",
        threadId: childId,
        sidekickFallbackOfRunId: runId,
        modelSelection: model("third"),
      });
    }).pipe(Effect.provide(workerDeps));
  }).pipe(Effect.scoped),
);

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    yield* TestClock.setTime(startMs);
    const startAt = DateTime.makeUnsafe(startMs);
    const queries = yield* Queue.unbounded<number>();
    const settings = {
      autoResumeLimitedThreads: true,
      snoozeLimitedThreads: false,
    };

    const databaseLayer = SqlitePersistence.layerMemory;
    const baseRuntime = ProviderReplayHarness.layerWithRegistry(
      { name: "usage-limit-recovery-worker" },
      ProviderAdapterRegistry.layerFromAdapters([]),
      { databaseLayer, runEffectWorker: false, settings },
    );
    const observedProjectionStore = Layer.effect(
      ProjectionStore.ProjectionStoreV2,
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        return ProjectionStore.ProjectionStoreV2.of({
          ...store,
          getLimitRecoveryCandidates: (now) =>
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
              Effect.andThen(store.getLimitRecoveryCandidates(now)),
            ),
        });
      }),
    ).pipe(Layer.provide(baseRuntime));

    const workerDeps = Layer.mergeAll(
      baseRuntime,
      observedProjectionStore,
      ProviderInstanceRegistry.layerEmpty,
      Scheduler.layer,
      ServerSettings.layerTest(settings),
    );

    const threadId = ThreadId.make("thread:limit-recovery-idle-sweep");
    const armedRunId = RunId.make("run:limit-recovery-armed");
    const failedRunId = RunId.make("run:limit-recovery-failed");

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      // Seed one armed thread whose resetAt is 60s ahead so SQLite reports a 60s wake time.
      const thread = makeThread(threadId, startAt, {
        limitRecovery: {
          runId: armedRunId,
          resetAt: DateTime.formatIso(DateTime.makeUnsafe(startMs + 60_000)),
          autoResume: true,
        },
      });
      yield* sink.write({
        events: [
          threadCreatedEvent("event:limit-sweep:thread", thread, startAt),
          runEvent(
            "event:limit-sweep:armed-run",
            "run.created",
            makeRun(threadId, armedRunId, startAt, {
              status: "completed",
              completedAt: startAt,
            }),
            startAt,
          ),
        ],
      });

      yield* Layer.build(UsageLimitRecoveryWorker.layer);

      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);

      const streamingEvent: OrchestrationV2DomainEvent = turnItemUpdatedEvent(
        "event:limit-sweep:assistant-delta",
        {
          id: TurnItemId.make("item:limit-sweep:assistant"),
          threadId,
          runId: armedRunId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "running",
          title: null,
          startedAt: DateTime.makeUnsafe(startMs + 60_000),
          completedAt: null,
          updatedAt: DateTime.makeUnsafe(startMs + 60_000),
          type: "assistant_message",
          messageId: MessageId.make("message:limit-sweep:assistant"),
          text: "working",
          streaming: true,
        },
        DateTime.makeUnsafe(startMs + 60_000),
      );
      yield* sink.write({ events: [streamingEvent] });
      yield* TestClock.adjust("30 seconds");

      const failedAt = DateTime.makeUnsafe(startMs + 90_000);
      yield* sink.write({
        events: [
          runEvent(
            "event:limit-sweep:failed-run",
            "run.updated",
            makeRun(threadId, failedRunId, failedAt, {
              ordinal: 2,
              status: "failed",
              completedAt: failedAt,
            }),
            failedAt,
          ),
        ],
      });
      yield* TestClock.adjust("5 seconds");
      // A streaming item does not wake the worker; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(workerDeps));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });

  it.effect.each([
    { cancel: "after its limit", cancelStatus: "failed", resumed: false },
    { cancel: "as its limit lands", cancelStatus: "cancel_requested", resumed: false },
    { cancel: "never", cancelStatus: null, resumed: true },
  ] as const)(
    "a delegated child whose task is cancelled $cancel resumes at the reset: $resumed",
    ({ cancel, cancelStatus, resumed }) =>
      Effect.gen(function* () {
        const driver = ProviderDriverKind.make("claudeAgent");
        const instanceId = ProviderInstanceId.make("claudeAgent");
        const modelSelection = { instanceId, model: "claude-test" };
        const cwd = yield* checkpointWorkspace("task-cancel-usage-limit");
        let limitInFlight: Effect.Effect<void> = Effect.void;
        const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
        const adapter = McpToolkitSupport.makeScriptedProviderAdapter({
          instanceId,
          driver,
          model: modelSelection.model,
          cwd,
          capabilities: ClaudeProviderCapabilities,
          turns,
          onInterrupt: () => Effect.suspend(() => limitInFlight),
        });
        const sweeps = new Map<string, Effect.Effect<void>>();
        const base = McpToolkitSupport.makeMcpTestBaseLayer({
          prefix: "t3-task-cancel-usage-limit-",
          name: "task-cancel-usage-limit",
          adapterRegistry: ProviderAdapterRegistry.layerSingle(adapter),
          settings: { autoResumeLimitedThreads: true },
          environmentDescriptor: descriptorOf(
            EnvironmentId.make("environment:task-cancel-limit"),
            "Task Cancel Limit",
          ),
        });
        const layerTest = Layer.merge(
          OrchestratorMcpService.layer,
          UsageLimitRecoveryWorker.layer.pipe(
            Layer.provide(
              Layer.succeed(Scheduler.Scheduler, {
                register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
                  Effect.gen(function* () {
                    const context = yield* Effect.context<R>();
                    sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
                  }),
              }),
            ),
          ),
        ).pipe(Layer.provideMerge(base));

        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const parentThreadId = ThreadId.make("thread:task-cancel-limit-parent");
          // Read the cursor before forking: `streamDomainEvents` reads it only once the fiber
          // runs, so an event committed in between would be missed and the join would hang.
          const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
            eventSink
              .latestSequence()
              .pipe(
                Effect.flatMap((afterSequence) =>
                  orchestrator
                    .streamDomainEventsFrom(afterSequence)
                    .pipe(
                      Stream.filter(predicate),
                      Stream.take(1),
                      Stream.runDrain,
                      Effect.forkScoped,
                    ),
                ),
              );
          const turnRunning = () =>
            watch(
              (event) =>
                event.type === "provider-turn.updated" && event.payload.status === "running",
            );
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create-parent"),
            threadId: parentThreadId,
            projectId: ProjectId.make("project:task-cancel-limit"),
            title: "Parent",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          const parentRunning = yield* turnRunning();
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("start-parent"),
            threadId: parentThreadId,
            messageId: MessageId.make("message:start-parent"),
            text: "Delegate a review",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          yield* Fiber.join(parentRunning);
          const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
          const childRunning = yield* turnRunning();
          const delegation = {
            type: "delegated_task.request",
            commandId: CommandId.make("delegate"),
            parentThreadId,
            parentRunId: parentRun.id,
            parentNodeId: parentRun.rootNodeId!,
            task: "Review the change",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            completionWake: "always",
            createdBy: "agent",
            creationSource: "mcp",
          } as const;
          yield* orchestrator.dispatch(delegation);
          yield* worker.drain();
          yield* Fiber.join(childRunning);
          const task = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
          const childThreadId = task.childThreadId!;
          const child = turns.find((entry) => entry.turn.threadId === childThreadId)!;
          const childTurn = (yield* orchestrator.getThreadProjection(childThreadId))
            .providerTurns[0]!;
          const sweep = Effect.andThen(
            Effect.suspend(() => sweeps.get("usage-limit-recovery")!),
            worker.drain(),
          );
          const scope: McpInvocationScope = {
            environmentId: EnvironmentId.make("environment:task-cancel-limit"),
            requestNamespace: "provider-session:task-cancel-limit",
            thread: {
              threadId: parentThreadId,
              providerSessionId: "provider-session:task-cancel-limit",
              providerInstanceId: instanceId,
            },
            client: undefined,
            capabilities: new Set(["orchestration"]),
            issuedAt: 1,
          };
          const cancelTask = Effect.gen(function* () {
            const result = yield* service.cancelTask(scope, {
              taskId: task.id,
              clientRequestId: "cancel-task",
            });
            yield* worker.drain();
            return result.status;
          });
          const now = yield* DateTime.now;
          const childFailed = yield* watch(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === child.turn.runId &&
              event.payload.status === "failed",
          );
          const hitLimit = Effect.forEach(
            [
              {
                type: "provider_turn.updated",
                driver,
                providerTurn: { ...childTurn, status: "failed", completedAt: now },
              },
              {
                type: "turn.terminal",
                driver,
                providerThreadId: childTurn.providerThreadId,
                providerTurnId: childTurn.id,
                runOrdinal: child.turn.runOrdinal,
                failureItemOrdinal: 1,
                status: "failed",
                failure: {
                  class: "usage_limit",
                  message: "Claude usage limit reached.",
                  code: null,
                  retryable: null,
                  resetAt: DateTime.formatIso(DateTime.add(now, { minutes: 1 })),
                },
                threadDisposition: "reusable",
              },
            ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>,
            (event) => Queue.offer(child.events, event),
            { discard: true },
          );
          let cancelled: string | null = null;
          if (cancel === "as its limit lands") {
            limitInFlight = hitLimit;
            cancelled = yield* cancelTask;
          } else {
            yield* hitLimit;
          }
          yield* Fiber.join(childFailed);
          yield* worker.drain();
          yield* sweep;
          if (cancel === "after its limit") cancelled = yield* cancelTask;
          if (cancel === "never") {
            const sibling = { ...delegation, commandId: CommandId.make("waiting-sibling") };
            yield* orchestrator.dispatch(sibling);
            const siblings = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents;
            const parked = yield* Deferred.make<void>();
            const start = yield* worker
              .runOnce({
                launchSlot: { capacity: 1, release: Deferred.succeed(parked, undefined) },
              })
              .pipe(Effect.forkScoped);
            yield* Deferred.await(parked);
            yield* TestClock.adjust("59 seconds");
            yield* orchestrator.dispatch(sibling);
            assert.deepEqual(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.map(
                (item) => item.id,
              ),
              siblings.map((item) => item.id),
            );
            assert.lengthOf(turns, 2);
            yield* service.cancelTask(scope, {
              taskId: siblings.find((item) => item.id !== task.id)!.id,
              clientRequestId: "cancel-waiting",
            });
            yield* Fiber.join(start);
            yield* TestClock.adjust("1 second");
            assert.lengthOf(turns, 2);
          }
          assert.equal(cancelled, cancelStatus);
          if (cancel !== "never") yield* TestClock.adjust("1 minute");
          yield* sweep;
          const childAfter = yield* orchestrator.getThreadProjection(childThreadId);
          assert.deepEqual(
            childAfter.messages.flatMap((message) =>
              message.role === "user" ? [message.text] : [],
            ),
            resumed ? ["Review the change", "Continue where you left off."] : ["Review the change"],
          );
        }).pipe(Effect.provide(layerTest));
      }),
  );
});

describe("sidekick fallback within delegation limits", () => {
  const task = { origin: "app_owned", status: "running" } as const;

  it("does not revive a task past the running limit or under a stopped parent", () => {
    const parent = { runs: [{ ordinal: 1, status: "completed" as const }], subagents: [task] };
    expect(parentAllowsSidekickFallback(parent, 0)).toBe(true);
    expect(parentAllowsSidekickFallback(parent, 2)).toBe(true);
    expect(parentAllowsSidekickFallback(parent, 1)).toBe(false);
    expect(
      parentAllowsSidekickFallback(
        { ...parent, runs: [...parent.runs, { ordinal: 2, status: "interrupted" }] },
        0,
      ),
    ).toBe(false);
  });

  it("counts the runs a replacement model took over from", () => {
    const first = { id: RunId.make("a"), userMessageId: MessageId.make("task") };
    const second = { id: RunId.make("b"), userMessageId: MessageId.make("sidekick-fallback:a") };
    expect([...sidekickRunChain([first, second], second)]).toEqual(["b", "a"]);
  });
});
