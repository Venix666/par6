import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import { migrationManifest, runMigrations } from "./Migrations.ts";
import PullRequestFilesViewed from "./Migrations/053_PullRequestFilesViewed.ts";
import RemoveRedundantProjectionIndexes from "./Migrations/056_RemoveRedundantProjectionIndexes.ts";
import OrchestrationV2 from "./Migrations/055_OrchestrationV2.ts";

const seedPreview = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations({ toMigrationInclusive: 52 });
  yield* Migrator.make({})({
    loader: Migrator.fromRecord({ "53_OrchestrationV2": OrchestrationV2 }),
  });
  yield* sql`
    INSERT INTO orchestration_v2_legacy_imports
      (thread_id, source_updated_at, shell_imported_at, transcript_imported_at, imported_message_count)
    VALUES ('preview-thread', '2026-09-15', '2026-09-15', '2026-09-16', 42)
  `;
  yield* sql`
    UPDATE effect_sql_migrations SET created_at = '2026-09-15 00:00:00' WHERE migration_id = 53
  `;
});

describe("V2 preview upgrade", () => {
  it.effect("upgrades a published preview without replaying V2 or losing import progress", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedPreview;
      const imports = yield* sql`SELECT * FROM orchestration_v2_legacy_imports`;
      assert.deepStrictEqual(yield* runMigrations(), [
        [53, "PullRequestFilesViewed"],
        [54, "ProjectionThreadsAutoSettleDisabledAt"],
        [56, "RemoveRedundantProjectionIndexes"],
        [57, "ScheduledTaskWebhooks"],
        [58, "WebhookRelayDeliveries"],
        [59, "McpAppModelContext"],
        [60, "ThreadSnapshotWindowIndexes"],
        [61, "PullRequestReviewGuides"],
        [62, "ThreadFailureLookupIndex"],
        [63, "DropUnusedV1Projections"],
        [64, "CanonicalizeThreadPullRequestLinks"],
        [65, "CodexUsageNativeTurnIndex"],
        [66, "RepairClientSettlementTimestamps"],
        [67, "ScheduledTaskFallback"],
        [68, "SpecMode"],
        [69, "WebhookDedupe"],
        [70, "ShellStopRequestIndex"],
        [71, "ThreadMessageSearch"],
        [72, "PeerLinks"],
        [73, "PeerLinkFence"],
        [74, "WaitingLinkRequestIndex"],
        [75, "ActiveTurnItemIndexes"],
        [76, "ExcludeAttachmentPlaceholdersFromSearch"],
        [77, "SubagentDeliveryState"],
        [78, "ProjectionProjectsPinArchive"],
        [79, "RepairBooleanSettledOverride"],
        [80, "DropOrchestrationEventCorrelationIndex"],
        [81, "DelegatedRecoveryIndexes"],
        [82, "ScheduledTaskThreadMode"],
        [83, "ProjectionMessageSearchText"],
        [84, "TurnItemConversationIndex"],
        [85, "CommandReadIndexes"],
        [86, "LastExecutedRunIndex"],
        [87, "TurnItemCounts"],
        [88, "QueuedTurnInputIndex"],
        [89, "ProjectionProjectsCustomTitle"],
        [90, "TurnItemTypeStatusIndex"],
        [91, "ShellThreadReadIndexes"],
        [92, "AuthConnectDevices"],
        [93, "AuthConnectDeniedRequests"],
        [94, "QueuedTurnInputIndexJsonValid"],
        [95, "ProviderTurnAttemptIndex"],
        [96, "TurnItemMessageOrdinalIndex"],
        [97, "TurnItemInlineWorkOutput"],
        [98, "RepairStaleTitleRegeneration"],
        [99, "IssueTrackerBindings"],
        [100, "ActiveShellIndexIndexes"],
        [101, "BackgroundRecoveryIndexes"],
        [102, "TurnStartReadIndexes"],
        [103, "DelegatedTaskReadIndexes"],
        [104, "ThreadItemCounts"],
        [105, "IssueTrackerAdditionalScopes"],
        [106, "ProjectionProjectsTrackedFolders"],
        [107, "TaskFolders"],
        [108, "WorktreePathKeyIndex"],
        [109, "DeferredSlashCommandIndex"],
        [110, "AgentFeedback"],
        [111, "IssueTrackerAccounts"],
        [112, "Workflows"],
        [113, "SupersededRunAttemptIndex"],
        [114, "LayoutCommandApprovals"],
        [115, "WorkflowSkippedRuns"],
        [116, "WorkflowRunIndexes"],
        [117, "WorkflowRunTags"],
        [118, "ForkHistoryMembership"],
        [119, "WorkflowMailSender"],
        [120, "WorkflowPools"],
        [121, "WorkflowRunSubject"],
        [122, "PeerLinkReachabilityErrors"],
        [123, "AgentFeedbackErrorCode"],
        [124, "WorkflowOpenedRunReceipts"],
        [125, "WorkflowRunTagIndex"],
        [126, "PullRequestThreadIndex"],
        [127, "WorkflowRunReferenceLookup"],
        [128, "ScheduledTaskPendingOutcome"],
        [129, "ScheduledRunPromptIndex"],
        [130, "RunRestartContinuationIndex"],
        [131, "PendingSettleScripts"],
        [132, "CleanMessageSearchIndex"],
        [133, "WorkflowRunResultPreviews"],
        [134, "DropCommandReceiptSequenceIndex"],
        [135, "StripStoredToolOutputImageBytes"],
        [136, "RefreshLinkLabelSearchText"],
        [137, "ScheduledTaskGateScript"],
        [138, "DropUnusedNodeAndTurnItemIndexes"],
        [139, "EffectClaimIndex"],
        [140, "ActiveShellIndexDelegatedFrom"],
        [141, "TurnItemFoldPlanningIndexes"],
        [142, "LimitRecoveryWakeIndex"],
        [143, "PendingHandoffIndex"],
        [144, "ThreadWorktreeLookupIndex"],
        [145, "IssueThreadIndex"],
        [146, "ScheduledTaskSendMode"],
        [147, "SubagentResultTransferIndex"],
        [148, "EffectOutboxPruneIndex"],
        [149, "WorkflowStepThreadIndex"],
        [150, "HomeWidgets"],
        [151, "HomeWidgetInlineWorkOutput"],
        [152, "ActiveThreadGroupIndex"],
        [153, "WebhookTaskDueIndex"],
        [154, "GuestShareLookupIndex"],
        [155, "RunUpdatedEventIndex"],
        [156, "WorkflowRunsByWorkflowIndex"],
        [157, "WorkflowExpiryIndexes"],
        [158, "WorkflowRunningStepIndex"],
        [159, "FreshContextRunIndex"],
        [160, "WorkflowRunsParentWaitIndex"],
        [161, "LiveRunForkIndex"],
        [162, "ProjectSettledThreadsIndex"],
        [163, "TimelineHistoryReadIndexes"],
        [164, "LegacyCommandReceiptsIndex"],
        [165, "ThreadMessageCjkSearch"],
        [166, "ProviderThreadNativeIdIndex"],
        [167, "ProviderTurnUsageIndex"],
        [168, "PendingMergeBackTransferIndex"],
        [169, "RemoteDelegatedTaskIndex"],
        [170, "TurnPlanningIndexes"],
        [171, "LiveWindowReadIndexes"],
        [172, "TaskFolderBaseBranch"],
        [173, "DeletedThreadWorktreeIndex"],
        [174, "PullRequestWatchCandidateIndex"],
        [175, "RemoteResultIndex"],
      ]);
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* sql`SELECT * FROM orchestration_v2_legacy_imports`, imports);
      const history = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
      `;
      assert.deepStrictEqual(
        history.map((row) => [row.migration_id, row.name] as const),
        migrationManifest,
      );
      assert.deepStrictEqual(
        yield* sql`SELECT created_at FROM effect_sql_migrations WHERE migration_id = 55`,
        [{ created_at: "2026-09-15 00:00:00" }],
      );
      yield* sql`
        INSERT INTO pull_request_files_viewed
          (provider, host, repository, number, viewer, path, revision, viewed_at)
        VALUES ('github', 'github.com', 'owner/repo', 1, 'viewer', 'file.ts', 'revision', '2026-09-17')
      `;
      assert.strictEqual((yield* sql`SELECT * FROM pull_request_files_viewed`).length, 1);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([true])("upgrades preview migration 54 with index cleanup %s", (withIndexes) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 52 });
      yield* Migrator.make({})({
        loader: Migrator.fromRecord({
          "53_PullRequestFilesViewed": PullRequestFilesViewed,
          "54_OrchestrationV2": OrchestrationV2,
          ...(withIndexes
            ? { "55_RemoveRedundantProjectionIndexes": RemoveRedundantProjectionIndexes }
            : {}),
        }),
      });
      yield* runMigrations();
      assert.deepStrictEqual(yield* runMigrations(), []);
      const history = yield* sql<{
        readonly migration_id: number;
        readonly name: string;
      }>`SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id`;
      assert.deepStrictEqual(
        history.map((row) => [row.migration_id, row.name] as const),
        migrationManifest,
      );
      const columns = yield* sql<{
        readonly name: string;
      }>`PRAGMA table_info(projection_threads)`;
      assert.ok(columns.some((column) => column.name === "auto_settle_disabled_at"));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
