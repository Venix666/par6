import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type ComputerUseApprovalKind,
  type ComputerUseApprovalRequest,
  type EnvironmentId,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { MonitorIcon, ShieldAlertIcon, SquareIcon } from "lucide-react";
import { useState } from "react";

import { computerUseEnvironment, useComputerUseState } from "~/state/computerUse";
import {
  useConnectedEnvironmentIds,
  useEnvironmentLabel,
  usePrimaryEnvironment,
} from "~/state/environments";
import { formatEnvironmentQueryError } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { textDirection } from "~/textDirection";
import {
  approvalPendingKey,
  hasComputerUseActivity,
  orderConnectedEnvironmentIds,
  visibleEnvironmentLabel,
} from "./ComputerUseStatusBar.logic";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Kbd } from "./ui/kbd";
import { toastManager } from "./ui/toast";

function approvalKindLabel(kind: ComputerUseApprovalKind, gt: ReturnType<typeof useGT>): string {
  switch (kind) {
    case "initial_control":
      return gt`First control`;
    case "new_app":
      return gt`New app`;
    case "sensitive_action":
      return gt`Sensitive action`;
  }
}

function ApprovalCard({
  environmentId,
  environmentLabel,
  approval,
  canOperate,
  onRespond,
  pending,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string | null;
  readonly approval: ComputerUseApprovalRequest;
  readonly canOperate: boolean;
  readonly onRespond: (
    environmentId: EnvironmentId,
    requestId: string,
    approved: boolean,
    allowThread?: boolean,
  ) => void;
  readonly pending: boolean;
}) {
  const gt = useGT();
  const appDetail = [approval.appName, approval.windowTitle]
    .filter((value): value is string => value !== null && value.trim().length > 0)
    .join(" · ");

  return (
    <div
      role="alertdialog"
      aria-label={gt`Computer use approval request`}
      className="pointer-events-auto flex w-full max-w-xl flex-col gap-2 rounded-xl border border-warning/40 bg-card px-3.5 py-2.5 text-card-foreground shadow-lg [-webkit-app-region:no-drag]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <ShieldAlertIcon aria-hidden="true" className="size-4 shrink-0 text-warning" />
          <Badge variant="warning" size="sm">
            {approvalKindLabel(approval.kind, gt)}
          </Badge>
          {environmentLabel !== null ? (
            <Badge variant="outline" size="sm" dir={textDirection(environmentLabel)}>
              {environmentLabel}
            </Badge>
          ) : null}
          <span
            className="truncate text-xs font-medium text-muted-foreground"
            dir={textDirection(approval.threadTitle)}
          >
            {approval.threadTitle}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={!canOperate || pending}
            onClick={() => onRespond(environmentId, approval.id, false)}
          >
            <T>Deny</T>
          </Button>
          {approval.kind !== "sensitive_action" ? (
            <Button
              size="sm"
              variant="outline"
              disabled={!canOperate || pending}
              onClick={() => onRespond(environmentId, approval.id, true, true)}
            >
              <T>Allow for this thread</T>
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="default"
            disabled={!canOperate || pending}
            onClick={() => onRespond(environmentId, approval.id, true)}
          >
            <T>Allow</T>
          </Button>
        </div>
      </div>
      <p
        className="max-h-32 overflow-y-auto text-sm font-medium break-all text-foreground"
        dir={textDirection(approval.summary)}
      >
        {approval.summary}
      </p>
      {appDetail.length > 0 ? (
        <p className="truncate text-xs text-muted-foreground" dir={textDirection(appDetail)}>
          {appDetail}
        </p>
      ) : null}
    </div>
  );
}

function EnvironmentComputerUseStatus({
  environmentId,
  showEnvironmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly showEnvironmentLabel: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { state } = useComputerUseState(environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const rawEnvironmentLabel = useEnvironmentLabel(environmentId);
  const emergencyStop = useAtomCommand(computerUseEnvironment.emergencyStop, {
    reportFailure: false,
  });
  const respondApproval = useAtomCommand(computerUseEnvironment.respondApproval, {
    reportFailure: false,
  });
  const [stopping, setStopping] = useState(false);
  const [pendingRequestIds, setPendingRequestIds] = useState<ReadonlySet<string>>(() => new Set());

  if (!hasComputerUseActivity(state)) {
    return null;
  }

  const activeController = state.activeController;
  const environmentLabel = visibleEnvironmentLabel(rawEnvironmentLabel, showEnvironmentLabel);

  const handleStop = async () => {
    if (stopping) return;
    setStopping(true);
    const result = await emergencyStop({
      environmentId,
      input: { reason: "Stopped from Par3 indicator." },
    });
    setStopping(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not stop computer control`,
        description: formatEnvironmentQueryError(result.cause, messages),
      });
    }
  };

  const handleRespond = async (
    targetEnvId: EnvironmentId,
    requestId: string,
    approved: boolean,
    allowThread?: boolean,
  ) => {
    const pendingKey = approvalPendingKey(targetEnvId, requestId);
    setPendingRequestIds((current) => {
      const next = new Set(current);
      next.add(pendingKey);
      return next;
    });
    const result = await respondApproval({
      environmentId: targetEnvId,
      input: { requestId, approved, ...(allowThread ? { allowThread } : {}) },
    });
    setPendingRequestIds((current) => {
      const next = new Set(current);
      next.delete(pendingKey);
      return next;
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: approved ? gt`Could not allow computer use` : gt`Could not deny computer use`,
        description:
          error instanceof Error
            ? error.message
            : formatEnvironmentQueryError(result.cause, messages),
      });
    }
  };

  return (
    <>
      {activeController !== null ? (
        <div
          role="status"
          aria-live="assertive"
          className="pointer-events-auto flex w-full max-w-2xl flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/50 bg-error-surface px-3.5 py-2 text-error-foreground shadow-lg [-webkit-app-region:no-drag]"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <MonitorIcon aria-hidden="true" className="size-4 shrink-0 text-destructive" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="text-sm font-semibold text-foreground">
                  <T>Agent is controlling your computer</T>
                </span>
                {environmentLabel !== null ? (
                  <Badge variant="outline" size="sm" dir={textDirection(environmentLabel)}>
                    {environmentLabel}
                  </Badge>
                ) : null}
                {activeController.allAppsAllowed ? (
                  <Badge variant="warning" size="sm">
                    <T>All apps allowed</T>
                  </Badge>
                ) : null}
                {state.emergencyStopUnavailable ? (
                  <Badge variant="warning" size="sm">
                    <T>
                      <Var>{state.emergencyStopShortcut}</Var> is not working. Use Stop.
                    </T>
                  </Badge>
                ) : (
                  <Kbd variant="outline">{state.emergencyStopShortcut}</Kbd>
                )}
              </div>
              <p className="truncate text-xs text-muted-foreground">
                {activeController.currentApp !== null && activeController.currentApp.length > 0 ? (
                  <T>
                    <Var>{activeController.threadTitle}</Var> ·{" "}
                    <Var>{activeController.currentApp}</Var>
                  </T>
                ) : (
                  <span dir={textDirection(activeController.threadTitle)}>
                    {activeController.threadTitle}
                  </span>
                )}
              </p>
            </div>
          </div>
          <Button
            size="sm"
            variant="destructive"
            disabled={!canOperate || stopping}
            onClick={() => void handleStop()}
          >
            <SquareIcon aria-hidden="true" />
            {stopping ? gt`Stopping…` : gt`Stop`}
          </Button>
        </div>
      ) : null}
      {state.pendingApprovals.map((approval) => {
        const pendingKey = approvalPendingKey(environmentId, approval.id);
        return (
          <ApprovalCard
            key={pendingKey}
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            approval={approval}
            canOperate={canOperate}
            pending={pendingRequestIds.has(pendingKey)}
            onRespond={(targetEnvId, requestId, approved, allowThread) =>
              void handleRespond(targetEnvId, requestId, approved, allowThread)
            }
          />
        );
      })}
    </>
  );
}

export function ComputerUseStatusBar() {
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const primaryEnvironment = usePrimaryEnvironment();
  const orderedEnvironmentIds = orderConnectedEnvironmentIds(
    connectedEnvironmentIds,
    primaryEnvironment?.environmentId ?? null,
  );

  if (orderedEnvironmentIds.length === 0) {
    return null;
  }

  const showEnvironmentLabel = orderedEnvironmentIds.length > 1;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-120 flex flex-col items-center gap-2 px-4">
      {orderedEnvironmentIds.map((environmentId) => (
        <EnvironmentComputerUseStatus
          key={environmentId}
          environmentId={environmentId}
          showEnvironmentLabel={showEnvironmentLabel}
        />
      ))}
    </div>
  );
}
