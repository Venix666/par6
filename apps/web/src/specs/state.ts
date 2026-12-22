import { useAtomValue } from "@effect/atom-react";
import {
  CommandId,
  NonNegativeInt,
  SpecSlug,
  type EnvironmentId,
  type ProjectId,
  type SpecDocument,
  type SpecMutationInput,
  type SpecQueryInput,
  type SpecQueryResult,
  type SpecRole,
  type SpecStatus,
  type SpecSummary,
  type ThreadId,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { Atom } from "effect/reactivity";
import { mSource, msg, useMessages, type M } from "gt-react";

import { randomUUID } from "../lib/utils";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment, specsLive, specsMutate, specsQuery } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";

const FALSE_ATOM = Atom.make(false).pipe(Atom.withLabel("web-specs-false"));

export function useEnvironmentSupportsSpecMode(environmentId: EnvironmentId | null): boolean {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  return config?.environment?.capabilities.specMode === true;
}

function useSpecMutatePermission(
  environmentId: EnvironmentId | null,
  input?: SpecMutationInput,
): boolean {
  const atom =
    environmentId === null ? FALSE_ATOM : specsMutate.permissionAtom(environmentId, input);
  return useAtomValue(atom);
}

export function useProjectSpecModeState(
  environmentId: EnvironmentId | null,
  projectId: ProjectId | null,
): {
  readonly capabilitiesSupported: boolean;
  readonly specModeEnabled: boolean;
  readonly canMutate: boolean;
} {
  const capabilitiesSupported = useEnvironmentSupportsSpecMode(environmentId);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const projectSettings = config
    ? resolveProjectSettings(config.settings, projectId).settings
    : null;
  const canMutate = useSpecMutatePermission(environmentId);
  return {
    capabilitiesSupported,
    specModeEnabled: capabilitiesSupported && projectSettings?.specModeEnabled === true,
    canMutate,
  };
}

export interface SpecsDataView {
  readonly data: SpecQueryResult | null;
  readonly specs: ReadonlyArray<SpecSummary>;
  readonly detail: SpecDocument | null;
  readonly isPending: boolean;
  readonly error: string | null;
  readonly refresh: () => void;
}

const EMPTY_SPECS_ARRAY: ReadonlyArray<SpecSummary> = [];

export function useSpecsData(
  environmentId: EnvironmentId | null,
  input: SpecQueryInput | null,
  enabled = true,
): SpecsDataView {
  const capabilitiesSupported = useEnvironmentSupportsSpecMode(environmentId);
  const active = enabled && capabilitiesSupported && environmentId !== null && input !== null;
  const target = active ? { environmentId, input } : null;

  const liveView = useEnvironmentQuery(target !== null ? specsLive(target) : null);
  const queryView = useEnvironmentQuery(target !== null ? specsQuery(target) : null);

  const liveUpdatedAt = liveView.dataUpdatedAt;
  const queryUpdatedAt = queryView.dataUpdatedAt;
  const data =
    liveView.data !== null && liveUpdatedAt >= queryUpdatedAt
      ? liveView.data
      : (queryView.data ?? liveView.data);

  return {
    data,
    specs: data?.specs ?? EMPTY_SPECS_ARRAY,
    detail: data?.detail ?? null,
    isPending: active && data === null && (liveView.isPending || queryView.isPending),
    error: queryView.error ?? liveView.error,
    refresh: () => {
      queryView.refresh();
      liveView.refresh();
    },
  };
}

export interface ThreadSpecBindingView {
  readonly specs: ReadonlyArray<SpecSummary>;
  readonly boundSpec: SpecDocument | null;
  readonly boundRole: SpecRole | null;
  readonly isPending: boolean;
  readonly error: string | null;
  readonly refresh: () => void;
}

export function useThreadSpecBinding(
  environmentId: EnvironmentId | null,
  projectId: ProjectId | null,
  threadId: ThreadId | null,
  enabled = true,
): ThreadSpecBindingView {
  const queryInput: SpecQueryInput | null =
    projectId !== null && threadId !== null
      ? {
          projectId,
          threadId,
        }
      : null;
  const view = useSpecsData(environmentId, queryInput, enabled);
  const detail = view.detail;
  const binding =
    detail !== null && threadId !== null
      ? (detail.bindings.find((entry) => entry.threadId === threadId) ?? null)
      : null;

  return {
    specs: view.specs,
    boundSpec: detail,
    boundRole: binding?.role ?? null,
    isPending: view.isPending,
    error: view.error,
    refresh: view.refresh,
  };
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type SpecMutationPayload = DistributiveOmit<SpecMutationInput, "commandId"> & {
  readonly commandId?: CommandId;
};

function withSpecMutationCommandId(payload: SpecMutationPayload): SpecMutationInput {
  const commandId = payload.commandId ?? CommandId.make(`spec-cmd-${randomUUID()}`);
  return {
    ...payload,
    commandId,
  } as SpecMutationInput;
}

export type SpecMutationOutcome =
  | { readonly ok: true; readonly document: SpecDocument }
  | { readonly ok: false; readonly message: string };

export function describeSpecFailure(error: unknown, m: M = mSource): string {
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = (error as { message: unknown }).message;
    if (typeof message === "string" && message.trim().length > 0) return message;
  }
  return m(msg("The spec request failed."));
}

export function useRunSpecMutation() {
  const m = useMessages();
  const runMutate = useAtomCommand(specsMutate, { reportFailure: false });
  return async (
    environmentId: EnvironmentId,
    payload: SpecMutationPayload,
  ): Promise<SpecMutationOutcome> => {
    const result = await runMutate({
      environmentId,
      input: withSpecMutationCommandId(payload),
    });
    if (result._tag === "Success") return { ok: true, document: result.value };
    if (isAtomCommandInterrupted(result))
      return { ok: false, message: m(msg("The request was cancelled.")) };
    return { ok: false, message: describeSpecFailure(squashAtomCommandFailure(result), m) };
  };
}

export function slugifySpecTitle(raw: string): string {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 80)
    .replace(/-+$/g, "");
  return normalized;
}

export function isValidSpecSlug(slug: string): boolean {
  return slug.length > 0 && slug.length <= 80 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug);
}

export function parseSpecSlugOrNull(raw: string): SpecSlug | null {
  const candidate = slugifySpecTitle(raw);
  if (!isValidSpecSlug(candidate)) {
    return null;
  }
  return SpecSlug.make(candidate);
}

export function makeSpecRevision(revision: number): typeof NonNegativeInt.Type {
  return NonNegativeInt.make(Math.max(0, Math.trunc(revision)));
}

export function formatSpecStatusLabel(status: SpecStatus, m: M = mSource): string {
  switch (status) {
    case "draft":
      return m(msg("Draft"));
    case "review":
      return m(msg("In review"));
    case "approved":
      return m(msg("Approved"));
    case "in-progress":
      return m(msg("In progress"));
    case "implemented":
      return m(msg("Implemented"));
    case "done":
      return m(msg("Done"));
    case "blocked":
      return m(msg("Blocked"));
    case "rejected":
      return m(msg("Rejected"));
  }
}

export function formatSpecStatusBadgeVariant(
  status: SpecStatus,
): "default" | "secondary" | "outline" | "destructive" | "success" | "warning" | "info" {
  switch (status) {
    case "approved":
    case "done":
    case "implemented":
      return "success";
    case "review":
    case "in-progress":
      return "info";
    case "blocked":
      return "warning";
    case "rejected":
      return "destructive";
    case "draft":
      return "secondary";
  }
}

export function formatSpecRoleLabel(role: SpecRole, m: M = mSource): string {
  switch (role) {
    case "requirements":
      return m(msg("Requirements"));
    case "implementation":
      return m(msg("Implementation"));
    case "test":
      return m(msg("Test"));
    case "researcher":
      return m(msg("Researcher"));
    case "verifier":
      return m(msg("Verifier"));
  }
}

export const ALL_SPEC_ROLES: ReadonlyArray<SpecRole> = [
  "requirements",
  "implementation",
  "test",
  "researcher",
  "verifier",
];
