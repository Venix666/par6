import {
  DEFAULT_COMPUTER_USE_EMERGENCY_STOP_SHORTCUT,
  EnvironmentId,
  IsoDateTime,
  ThreadId,
  type ComputerUseState,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  approvalPendingKey,
  hasComputerUseActivity,
  orderConnectedEnvironmentIds,
  visibleEnvironmentLabel,
} from "./ComputerUseStatusBar.logic";

const primaryId = EnvironmentId.make("env-primary");
const remoteId = EnvironmentId.make("env-remote");
const thirdId = EnvironmentId.make("env-third");
const now = IsoDateTime.make("2026-12-23T18:00:00.000Z");

function makeState(overrides: Partial<ComputerUseState> = {}): ComputerUseState {
  return {
    enabled: true,
    allowSidekick: true,
    emergencyStopShortcut: DEFAULT_COMPUTER_USE_EMERGENCY_STOP_SHORTCUT,
    supported: true,
    unsupportedReason: null,
    activeController: null,
    pendingApprovals: [],
    lastEmergencyStopAt: null,
    lastEmergencyStopReason: null,
    ...overrides,
  };
}

describe("ComputerUseStatusBar logic", () => {
  it("orders the primary environment first and keeps the rest in connection order", () => {
    expect(orderConnectedEnvironmentIds([remoteId, primaryId, thirdId], primaryId)).toEqual([
      primaryId,
      remoteId,
      thirdId,
    ]);
  });

  it("keeps the connection order when the primary environment is absent or unknown", () => {
    expect(orderConnectedEnvironmentIds([remoteId, thirdId], primaryId)).toEqual([
      remoteId,
      thirdId,
    ]);
    expect(orderConnectedEnvironmentIds([remoteId, thirdId], null)).toEqual([remoteId, thirdId]);
    expect(orderConnectedEnvironmentIds([], primaryId)).toEqual([]);
  });

  it("treats only an active controller or pending approvals as activity", () => {
    expect(hasComputerUseActivity(null)).toBe(false);
    expect(hasComputerUseActivity(makeState())).toBe(false);
    expect(
      hasComputerUseActivity(
        makeState({
          activeController: {
            threadId: ThreadId.make("thread-1"),
            threadTitle: "Deploy dashboard",
            currentApp: null,
            lastToolName: null,
            acquiredAt: now,
            lastActionAt: now,
          },
        }),
      ),
    ).toBe(true);
    expect(
      hasComputerUseActivity(
        makeState({
          pendingApprovals: [
            {
              id: "approval-1",
              threadId: ThreadId.make("thread-1"),
              threadTitle: "Deploy dashboard",
              kind: "initial_control",
              toolName: "computer_click",
              summary: "Click submit",
              appName: "Browser",
              windowTitle: "Example",
              requestedAt: now,
            },
          ],
        }),
      ),
    ).toBe(true);
  });

  it("shows an environment label only when several environments are connected and the label is non-blank", () => {
    expect(visibleEnvironmentLabel("Remote Windows", true)).toBe("Remote Windows");
    expect(visibleEnvironmentLabel("Remote Windows", false)).toBeNull();
    expect(visibleEnvironmentLabel(null, true)).toBeNull();
    expect(visibleEnvironmentLabel("   ", true)).toBeNull();
  });

  it("keys pending approvals by both environment and request id", () => {
    expect(approvalPendingKey(primaryId, "approval-1")).toBe("env-primary:approval-1");
    expect(approvalPendingKey(remoteId, "approval-1")).not.toBe(
      approvalPendingKey(primaryId, "approval-1"),
    );
  });
});
