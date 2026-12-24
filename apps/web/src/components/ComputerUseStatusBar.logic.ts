import type { ComputerUseState, EnvironmentId } from "@t3tools/contracts";

export function orderConnectedEnvironmentIds(
  connectedEnvironmentIds: ReadonlyArray<EnvironmentId>,
  primaryEnvironmentId: EnvironmentId | null,
): ReadonlyArray<EnvironmentId> {
  if (primaryEnvironmentId === null || !connectedEnvironmentIds.includes(primaryEnvironmentId)) {
    return connectedEnvironmentIds;
  }
  return [
    primaryEnvironmentId,
    ...connectedEnvironmentIds.filter((id) => id !== primaryEnvironmentId),
  ];
}

export function hasComputerUseActivity(state: ComputerUseState | null): state is ComputerUseState {
  return state !== null && (state.activeController !== null || state.pendingApprovals.length > 0);
}

export function visibleEnvironmentLabel(
  label: string | null,
  showEnvironmentLabel: boolean,
): string | null {
  if (!showEnvironmentLabel || label === null || label.trim().length === 0) {
    return null;
  }
  return label;
}

export function approvalPendingKey(environmentId: EnvironmentId, requestId: string): string {
  return `${environmentId}:${requestId}`;
}
