import type { OrchestrationV2DomainEvent, OrchestrationV2RunStatus } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as ComputerUseService from "./ComputerUseService.ts";

const FINISHED: ReadonlySet<OrchestrationV2RunStatus> = new Set([
  "completed",
  "failed",
  "interrupted",
  "cancelled",
]);

/** Gives the desktop back when a thread's agent finishes. Its approvals are kept. */
export class ComputerUseRunReactor extends Context.Service<
  ComputerUseRunReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/computerUse/ComputerUseRunReactor") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const computerUse = yield* ComputerUseService.ComputerUseService;

  const handle: ComputerUseRunReactor["Service"]["handle"] = Effect.fnUntraced(
    function* (event) {
      // A queued run that is cancelled never started, so it never held the desktop.
      if (
        event.type !== "run.updated" ||
        !FINISHED.has(event.payload.status) ||
        event.payload.startedAt === null
      ) {
        return;
      }
      const state = yield* computerUse.getState;
      if (
        state.activeController?.threadId !== event.threadId &&
        !state.pendingApprovals.some((request) => request.threadId === event.threadId)
      ) {
        return;
      }
      // A late update for an old run must not interrupt the one now running.
      const { runs } = yield* projections.getThreadRecords(event.threadId, ["runs"], {
        runStatuses: ["preparing", "starting", "running", "waiting"],
      });
      if (runs.length > 0) return;
      yield* computerUse.releaseControl(event.threadId);
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("releasing computer control after a run failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  const start: ComputerUseRunReactor["Service"]["start"] = Effect.fn("ComputerUseRunReactor.start")(
    function* () {
      yield* forkParked(Stream.runForEach(engine.streamReactorEvents("lifecycle"), handle));
    },
  );

  return ComputerUseRunReactor.of({ start, handle });
});

export const layer = Layer.effect(ComputerUseRunReactor, make);
