import { createComputerUseEnvironmentAtoms } from "@t3tools/client-runtime/state/computerUse";
import type { ComputerUseState, EnvironmentId } from "@t3tools/contracts";
import { useMessages } from "gt-react";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "./query";

export const computerUseEnvironment = createComputerUseEnvironmentAtoms(connectionAtomRuntime);

export function useComputerUseState(environmentId: EnvironmentId | null): {
  readonly state: ComputerUseState | null;
  readonly loaded: boolean;
  readonly error: string | null;
  readonly refresh: () => void;
} {
  const resolve = useMessages();
  const query = useEnvironmentQuery(
    environmentId === null ? null : computerUseEnvironment.state({ environmentId, input: {} }),
    resolve,
  );
  return {
    state: query.data,
    loaded: query.data !== null,
    error: query.error,
    refresh: query.refresh,
  };
}
