import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createComputerUseEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    state: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:computer-use:state",
      tag: WS_METHODS.subscribeComputerUseState,
      idleTtlMs: 30_000,
    }),
    getState: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:computer-use:get-state",
      tag: WS_METHODS.computerUseGetState,
    }),
    emergencyStop: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:computer-use:emergency-stop",
      tag: WS_METHODS.computerUseEmergencyStop,
    }),
    respondApproval: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:computer-use:respond-approval",
      tag: WS_METHODS.computerUseRespondApproval,
    }),
    releaseControl: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:computer-use:release-control",
      tag: WS_METHODS.computerUseReleaseControl,
    }),
  };
}
