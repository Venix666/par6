import {
  CommandId,
  MessageId,
  type NodeId,
  type OrchestrationV2DomainEvent,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { reportLabel } from "@t3tools/provider-core/server/notification";
import { SIDEKICK_BRIEF_OPENING } from "@t3tools/provider-core/server/orchestrationInstructions";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";

interface Watched {
  readonly cwd: string;
  readonly head: string;
  readonly since: string;
  readonly parentThreadId: ThreadId;
  readonly taskId: NodeId;
}

/**
 * Sidekicks are only asked not to commit. When one works in its parent's folder, this compares
 * HEAD before and after its run and tells the parent about new commits. It never blocks them.
 * A server restart mid-run forgets the starting HEAD, so that run is not reported.
 */
export class SidekickCommitWarning extends Context.Service<
  SidekickCommitWarning,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly observe: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/SidekickCommitWarning") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const git = yield* GitVcsDriver.GitVcsDriver;
  // Null marks a run already judged not worth watching, so later updates cost nothing.
  const runs = new Map<RunId, Watched | null>();

  const snapshot = Effect.fnUntraced(function* (threadId: ThreadId, runId: RunId) {
    const shell = yield* projections.getThreadShell(threadId);
    if (shell === null || shell.lineage.relationshipToParent !== "subagent") return null;
    const child = yield* projections.getThreadRecords(threadId, ["runs", "messages"], {
      messageRoles: ["user"],
    });
    const { thread } = child;
    const parentThreadId = thread.lineage.parentThreadId;
    const taskId =
      child.runs.find((run) => run.id === runId)?.delegatedTaskId ??
      (thread.forkedFrom?.type === "node" ? thread.forkedFrom.nodeId : undefined);
    if (parentThreadId === null || taskId === undefined) return null;
    if (!child.messages.some((message) => message.text.includes(SIDEKICK_BRIEF_OPENING)))
      return null;
    const parent = yield* projections.getThreadRecords(parentThreadId, []);
    // A separate worktree is the sidekick's own; commits there are not the parent's concern.
    if (parent.thread.worktreePath !== thread.worktreePath) return null;
    const cwd =
      thread.worktreePath ??
      Option.getOrUndefined(yield* projects.get(thread.projectId))?.workspaceRoot;
    if (cwd === undefined) return null;
    const { commitSha } = yield* git.resolveCommit({ cwd, revision: "HEAD" });
    const since = DateTime.formatIso(yield* DateTime.now);
    return { cwd, head: commitSha, since, parentThreadId, taskId } satisfies Watched;
  });

  const report = Effect.fnUntraced(function* (
    childThreadId: ThreadId,
    runId: RunId,
    watched: Watched,
  ) {
    // --since leaves out older commits that a checkout or reset merely moved HEAD onto.
    const { stdout } = yield* git.execute({
      operation: "SidekickCommitWarning.newCommits",
      cwd: watched.cwd,
      args: ["rev-list", "--abbrev-commit", `--since=${watched.since}`, `${watched.head}..HEAD`],
    });
    const commits = stdout.split("\n").filter((line) => line !== "");
    if (commits.length === 0) return;
    const parent = yield* projections.getThreadRecords(watched.parentThreadId, ["subagents"], {
      subagentIds: [watched.taskId],
    });
    const task = parent.subagents.find((task) => task.id === watched.taskId);
    if (task === undefined || parent.thread.archivedAt !== null || parent.thread.deletedAt !== null)
      return;
    const label = reportLabel(task.title?.trim() || task.prompt);
    const count = commits.length === 1 ? "1 commit" : `${commits.length} commits`;
    yield* engine.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`server:sidekick-commit:${runId}`),
      threadId: watched.parentThreadId,
      messageId: MessageId.make(`message:sidekick-commit:${runId}`),
      text: `Warning: ${count} appeared in the shared folder while delegated task ${task.id} was running (${commits.slice(0, 10).join(", ")}). Sidekicks are told not to commit. Tell the user, and review these commits before you commit or push. Do not undo them unless the user asks.`,
      notification: {
        source: { kind: "delegated_task", taskIds: [task.id], childThreadId },
        outcome: "updated",
        summary: `${count} made in the shared folder while sidekick${label === undefined ? "" : ` "${label}"`} ran`,
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
    });
  });

  const observe: SidekickCommitWarning["Service"]["observe"] = Effect.fn(
    "SidekickCommitWarning.observe",
  )(
    function* (event) {
      if (event.type !== "run.created" && event.type !== "run.updated") return;
      const { id: runId, status } = event.payload;
      // Before "starting" a worktree child may not have its worktree yet.
      if (status === "starting" || status === "running") {
        if (!runs.has(runId)) runs.set(runId, yield* snapshot(event.threadId, runId));
        return;
      }
      if (status === "queued" || status === "preparing" || status === "waiting") return;
      const watched = runs.get(runId);
      runs.delete(runId);
      if (watched) yield* report(event.threadId, runId, watched);
    },
    // A folder that is not a Git repository, or has no commit yet, is simply not watched.
    Effect.catchCause((cause) =>
      Effect.logDebug("could not check a sidekick's commits", { cause }),
    ),
  );

  const start: SidekickCommitWarning["Service"]["start"] = Effect.fn("SidekickCommitWarning.start")(
    function* () {
      yield* forkParked(
        Stream.runForEach(engine.streamReactorEvents("lifecycle"), observe).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("sidekick commit warning event stream failed", { cause }),
          ),
        ),
      );
    },
  );

  return SidekickCommitWarning.of({ start, observe });
});

export const layer = Layer.effect(SidekickCommitWarning, make);
