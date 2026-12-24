import { useAtomValue } from "@effect/atom-react";
import { pastedSecretReferenceFiles } from "@t3tools/client-runtime/secret-request";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useParams } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  getAddProjectInitialQuery,
  getCloneDestinationPath,
  getCloneDirectoryPath,
  projectSubdirectory,
} from "@t3tools/client-runtime/operations/projects";
import { resolvePastedPath } from "@t3tools/shared/path";
import {
  type EnvironmentId,
  type ProjectIgnoredFile,
  type ScopedProjectRef,
  repositoryCloneRemoteUrl,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";
import {
  type CloneProtocol,
  cloneUrlForProtocol,
  cloneUrlProtocol,
  withoutRemoteUrlCredentials,
} from "@t3tools/shared/cloneUrl";
import { AsyncResult, Atom } from "effect/reactivity";
import { ArrowRightIcon } from "lucide-react";
import { useId, useState } from "react";
import { mSource, useMessages, T, useGT, Var, plural, part } from "gt-react";
import { create } from "zustand";

import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { useAddProjectTargets } from "../hooks/useAddProjectTargets";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useLogicalProjectEnvironments } from "../hooks/useLogicalProjectEnvironments";
import {
  type AddProjectFileCopy,
  COPIED_FILES_MAX_COUNT,
  COPYABLE_FILE_MAX_BYTES,
  addProjectToMachine,
  isDefaultCopiedFile,
} from "../lib/addProjectToMachine";
import { formatBytes } from "../lib/formatBytes";
import { seedDraftModelSelection } from "../lib/seedDraftModelSelection";
import { newProjectId } from "../lib/utils";
import { readProject, subscribeProject, useProject } from "../state/entities";
import { useEnvironments } from "../state/environments";
import { holdProjectCloneToasts, silenceProjectCloneToasts } from "../state/projectClones";
import { projectEnvironment } from "../state/projects";
import { formatEnvironmentQueryError } from "../state/query";
import { useDebouncedValue } from "../state/queries";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { MiddleTruncate } from "./ui/middle-truncate";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { Toggle, ToggleGroup } from "./ui/toggle-group";
import { textDirection } from "~/textDirection";

interface AddProjectToMachineRequest {
  readonly projectRef: ScopedProjectRef;
  readonly targetEnvironmentId: EnvironmentId | null;
  readonly onReady?: (target: ScopedProjectRef) => void;
}

const useRequest = create<{ request: AddProjectToMachineRequest | null; session: number }>(() => ({
  request: null,
  session: 0,
}));

let endRequestWithProject: (() => void) | null = null;

/** Opens the dialog that clones a project onto another connected machine. */
export function openAddProjectToMachine(request: AddProjectToMachineRequest) {
  if (readProject(request.projectRef) === null) return;
  endRequestWithProject?.();
  // The request ends when its project goes away, so a project that comes back
  // later cannot reopen a dialog nobody asked for.
  endRequestWithProject = subscribeProject(request.projectRef, (project) => {
    if (project === null) close();
  });
  useRequest.setState((state) => ({ request, session: state.session + 1 }));
}

function close() {
  endRequestWithProject?.();
  endRequestWithProject = null;
  useRequest.setState({ request: null });
}

export function AddProjectToMachineDialogHost() {
  const request = useRequest((state) => state.request);
  const session = useRequest((state) => state.session);
  return request ? <AddProjectToMachineDialog key={session} request={request} /> : null;
}

function AddProjectToMachineDialog({ request }: { request: AddProjectToMachineRequest }) {
  const m = useMessages();
  const gt = useGT();
  const id = useId();
  const project = useProject(request.projectRef);
  const handleNewThread = useNewThreadHandler();
  const { draftId: routeDraftId } = useParams({ strict: false });
  const { environments } = useEnvironments();
  const logicalEnvironments = useLogicalProjectEnvironments(project, false);
  const availableTargets = useAddProjectTargets(project, logicalEnvironments);
  const targets = request.onReady
    ? availableTargets.filter((target) => target.environmentId === request.targetEnvironmentId)
    : availableTargets;
  const [targetId, setTargetId] = useState(request.targetEnvironmentId);
  const defaultTarget =
    targets.toSorted(
      (a, b) => a.label.localeCompare(b.label) || a.environmentId.localeCompare(b.environmentId),
    )[0] ?? null;
  const target = targets.find((t) => t.environmentId === targetId) ?? defaultTarget;
  const source = environments.find((env) => env.environmentId === request.projectRef.environmentId);
  // An environment on an older version reports the remote URL as configured, login included.
  const members = project?.repositoryIdentity?.members ?? null;
  const sourceUrls = (
    members
      ? members.map((member) => member.remoteUrl)
      : [
          project?.repositoryIdentity
            ? (repositoryCloneRemoteUrl(project.repositoryIdentity) ?? "")
            : "",
        ]
  ).map(withoutRemoteUrlCredentials);
  const [protocol, setProtocol] = useState<CloneProtocol | null>(() =>
    sharedCloneProtocol(sourceUrls),
  );
  const canSwitchProtocol = sourceUrls.every(
    (url) => cloneUrlForProtocol(url, "ssh") && cloneUrlForProtocol(url, "https"),
  );
  const cloneUrl = (url: string) => {
    const sanitized = withoutRemoteUrlCredentials(url);
    return (protocol ? cloneUrlForProtocol(sanitized, protocol) : null) ?? sanitized;
  };

  const targetEnvironment = environments.find((env) => env.environmentId === target?.environmentId);
  const defaultPath = getCloneDestinationPath(
    getAddProjectInitialQuery(targetEnvironment?.serverConfig?.settings.addProjectBaseDirectory),
    members
      ? folderName(project?.workspaceRoot ?? "")
      : getCloneDirectoryPath(
          sourceUrls[0] ?? "",
          targetEnvironment?.serverConfig?.settings.ghqCloneLayout === true,
        ),
  );
  const [pathOverride, setPathOverride] = useState<string | null>(null);
  const destinationPath = pathOverride ?? defaultPath;

  const capabilities = source?.serverConfig?.environment.capabilities;
  const canListFiles = capabilities?.ignoredFileListing === true;
  const canSearchFiles = canListFiles && capabilities?.ignoredFileSearch === true;
  const sourceEnvironmentId = project?.environmentId ?? null;
  const workspaceRoot = project?.workspaceRoot ?? "";
  const subdirectory = projectSubdirectory(project?.repositoryIdentity?.rootPath, workspaceRoot);
  const fileSources: IgnoredFileSourcesKey["sources"] = members
    ? members.map((member) => ({
        cwd: `${workspaceRoot}/${member.path}`,
        label: member.path,
        targetPrefix: `${member.path}/`,
      }))
    : [
        {
          cwd: workspaceRoot,
          label: null,
          targetPrefix: subdirectory ? `${subdirectory}/` : "",
        },
      ];
  const ignoredFileSourcesFor = (query: string | null) =>
    sourceEnvironmentId && canListFiles && (query === null || query.length > 0)
      ? ignoredFileSourcesAtom(
          JSON.stringify({
            environmentId: sourceEnvironmentId,
            sources: fileSources,
            query,
          } satisfies IgnoredFileSourcesKey),
        )
      : NO_IGNORED_FILES_ATOM;
  const allIgnoredFiles = useAtomValue(ignoredFileSourcesFor(null));
  const [fileQuery, setFileQuery] = useState("");
  const sentFileQuery = useDebouncedValue(fileQuery.trim(), 120);
  const searching = canSearchFiles && sentFileQuery.length > 0;
  const searchedFiles = useAtomValue(ignoredFileSourcesFor(searching ? sentFileQuery : ""));
  const ignoredFiles = searching ? searchedFiles : allIgnoredFiles;
  const files = ignoredFiles.files;
  // Keyed by path with the file kept, so picks made under one search survive the next.
  const [selected, setSelected] = useState<ReadonlyMap<string, IgnoredFileEntry> | null>(null);
  const selectedFiles = selected ?? defaultSelection(allIgnoredFiles.files);
  const copyable = files.filter((file) => file.byteLength <= COPYABLE_FILE_MAX_BYTES);
  const allCopyableSelected = copyable.every((file) => selectedFiles.has(file.path));
  const atSelectionLimit = selectedFiles.size >= COPIED_FILES_MAX_COUNT;
  const selectedBytes = [...selectedFiles.values()].reduce(
    (total, file) => total + file.byteLength,
    0,
  );

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The project or every target can vanish while the dialog is open. Submitting
  // before the file list loads would silently skip the default .env copies.
  const unavailable =
    project === null || target === null || (canListFiles && allIgnoredFiles.loading);
  const toggleFile = (file: IgnoredFileEntry, checked: boolean) => {
    const next = new Map(selectedFiles);
    if (!checked) next.delete(file.path);
    else if (!atSelectionLimit) next.set(file.path, file);
    setSelected(next);
  };
  const toggleShownFiles = () => {
    const next = new Map(selectedFiles);
    for (const file of copyable) {
      if (allCopyableSelected) next.delete(file.path);
      else if (next.size < COPIED_FILES_MAX_COUNT) next.set(file.path, file);
    }
    setSelected(next);
  };

  // Lands the user on the new machine right away; its composer shows the clone
  // and holds sends until it finishes. A draft open on the source project moves
  // over with whatever was typed in it.
  const openClonedProject = (targetRef: ScopedProjectRef) => {
    const drafts = useComposerDraftStore.getState();
    const draftId = routeDraftId as DraftId | undefined;
    const draft = draftId ? drafts.getDraftSession(draftId) : null;
    if (
      draftId &&
      draft &&
      !draft.promotedTo &&
      draft.environmentId === request.projectRef.environmentId &&
      draft.projectId === request.projectRef.projectId &&
      pastedSecretReferenceFiles(drafts.getComposerDraft(draftId)?.prompt ?? "").length === 0
    ) {
      drafts.setDraftThreadContext(draftId, {
        projectRef: targetRef,
        environmentSelection: "manual",
        loadBalancedEnvironmentId: null,
      });
      seedDraftModelSelection(draftId, targetRef);
      return;
    }
    void handleNewThread(targetRef);
  };

  const submit = async () => {
    if (!project || !target || submitting) return;
    if (destinationPath.trim().length === 0) {
      setError(gt`Choose a folder on the other machine.`);
      return;
    }
    setSubmitting(true);
    setError(null);
    const requestedId = newProjectId();
    // The clone list can arrive before the start reply.
    const releaseToastHold = holdProjectCloneToasts(
      scopeProjectRef(target.environmentId, requestedId),
    );
    try {
      const projectId = await addProjectToMachine(
        {
          sourceEnvironmentId: project.environmentId,
          target: { environmentId: target.environmentId, label: target.label },
          projectId: requestedId,
          title: project.title,
          clone: members
            ? {
                repositories: members.map((member) => ({
                  path: member.path,
                  remoteUrl: cloneUrl(member.remoteUrl),
                })),
              }
            : { remoteUrl: cloneUrl(sourceUrls[0] ?? "") },
          destinationPath: destinationPath.trim(),
          ...(members ? {} : { subdirectory }),
          files: [...selectedFiles.values()],
        },
        request.onReady ? { waitUntilReady: true } : undefined,
      );
      if (useRequest.getState().request === request) {
        const targetRef = scopeProjectRef(target.environmentId, projectId);
        close();
        if (request.onReady) request.onReady(targetRef);
        else {
          silenceProjectCloneToasts(targetRef);
          openClonedProject(targetRef);
        }
      }
    } catch (cause) {
      setError(thrownErrorMessage(cause, m) ?? gt`Could not start the clone.`);
      setSubmitting(false);
    }
    releaseToastHold();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-xl">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>Add to another machine</T>
            </DialogTitle>
            <DialogDescription>
              {members ? (
                gt`${plural({ count: members.length }, { one: part`Clone the ${{ count: members.length }} repository in ${{ project: project?.title ?? "" }} into a new folder and bring the local files git does not track.`, other: part`Clone the ${{ count: members.length }} repositories in ${{ project: project?.title ?? "" }} into a new folder and bring the local files git does not track.` })}`
              ) : (
                <T>
                  Clone <Var>{project?.repositoryIdentity?.displayName ?? project?.title}</Var> and
                  bring the local files git does not track.
                </T>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3">
              <div className="flex min-w-0 flex-col gap-1">
                <span className="flex min-w-0 items-center gap-1.5 font-medium text-sm">
                  <EnvironmentMachineIcon
                    kind={resolveEnvironmentMachineKind(source?.serverConfig ?? null)}
                    className="size-3.5 shrink-0"
                  />
                  <span className="truncate" dir={source ? textDirection(source.label) : undefined}>
                    {source?.label ?? gt`This machine`}
                  </span>
                </span>
                <span className="flex min-w-0 font-mono text-muted-foreground text-xs">
                  <MiddleTruncate value={project?.workspaceRoot ?? ""} />
                </span>
              </div>
              <div className="flex w-28 flex-col items-center gap-0.5 text-muted-foreground text-xs">
                {/* oxlint-disable-next-line t3code/no-untranslated-copy -- git command name */}
                <span>git clone</span>
                <span className="flex w-full items-center">
                  <span className="h-px flex-1 bg-border" />
                  <ArrowRightIcon className="-ms-1 size-3.5" aria-hidden />
                </span>
                <span>
                  {selectedFiles.size === 0
                    ? gt`no files`
                    : gt`${plural(
                        { count: selectedFiles.size },
                        {
                          one: part`+ ${{ count: selectedFiles.size }} file`,
                          other: part`+ ${{ count: selectedFiles.size }} files`,
                        },
                      )}`}
                </span>
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                {targets.length > 1 ? (
                  <Select
                    value={target?.environmentId ?? null}
                    onValueChange={(value) => {
                      if (!value) return;
                      setTargetId(value);
                      setError(null);
                    }}
                    items={targets.map((t) => ({ value: t.environmentId, label: t.label }))}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Machine to add the project to`}>
                      {target ? (
                        <EnvironmentMachineIcon kind={target.machine} className="size-3.5" />
                      ) : null}
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {targets.map((t) => (
                        <SelectItem key={t.environmentId} value={t.environmentId}>
                          <span className="inline-flex items-center gap-1.5">
                            <EnvironmentMachineIcon kind={t.machine} className="size-3" />
                            {t.label}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                ) : (
                  <span className="flex min-w-0 items-center gap-1.5 font-medium text-sm">
                    {target ? (
                      <EnvironmentMachineIcon kind={target.machine} className="size-3.5 shrink-0" />
                    ) : null}
                    <span
                      className="truncate"
                      dir={target ? textDirection(target.label) : undefined}
                    >
                      {target?.label ?? gt`No machine available`}
                    </span>
                  </span>
                )}
                <span className="flex min-w-0 font-mono text-muted-foreground text-xs">
                  <MiddleTruncate value={destinationPath} />
                </span>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label>
                <T>Clone over</T>
              </Label>
              {canSwitchProtocol ? (
                <ToggleGroup
                  aria-label={gt`Clone protocol`}
                  value={protocol ? [protocol] : []}
                  onValueChange={(next) => {
                    const value = next[0];
                    if (value !== "ssh" && value !== "https") return;
                    setProtocol(value);
                    setError(null);
                  }}
                >
                  <Toggle value="ssh">SSH</Toggle>
                  <Toggle value="https">HTTPS</Toggle>
                </ToggleGroup>
              ) : null}
              {members ? (
                <div className="flex max-h-24 flex-col gap-0.5 overflow-y-auto">
                  {members.map((member) => (
                    <span
                      key={member.path}
                      className="truncate font-mono text-muted-foreground text-xs"
                    >
                      {member.path}: {cloneUrl(member.remoteUrl)}
                    </span>
                  ))}
                </div>
              ) : (
                <span className="truncate font-mono text-muted-foreground text-xs">
                  {cloneUrl(sourceUrls[0] ?? "")}
                </span>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-path`}>
                {target
                  ? gt`Folder on ${{ machine: target.label }}`
                  : gt`Folder on the other machine`}
              </Label>
              <Input
                id={`${id}-path`}
                value={destinationPath}
                onChange={(event) => {
                  setPathOverride(resolvePastedPath(destinationPath, event.target.value));
                  setError(null);
                }}
                spellCheck={false}
                autoComplete="off"
              />
            </div>

            {canListFiles ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center gap-2">
                  <Label className="flex-1">
                    <T>Copy ignored files</T>
                  </Label>
                  {copyable.length > 0 ? (
                    <>
                      <span className="text-muted-foreground text-xs">
                        {gt`${{ selected: selectedFiles.size }} of ${{ total: allIgnoredFiles.files.length }}`}
                        {selectedBytes > 0 ? ` · ${formatBytes(selectedBytes)}` : ""}
                      </span>
                      <Button type="button" variant="ghost" size="xs" onClick={toggleShownFiles}>
                        {allCopyableSelected
                          ? gt({ context: "select no files" })`None`
                          : gt({ context: "select all files" })`All`}
                      </Button>
                    </>
                  ) : null}
                </div>
                {canSearchFiles && (allIgnoredFiles.truncated || fileQuery.length > 0) ? (
                  // Native search inputs clear on Escape even during IME composition.
                  <Input
                    size="sm"
                    type="text"
                    role="searchbox"
                    enterKeyHint="search"
                    aria-label={gt`Search ignored files`}
                    placeholder={gt`Search ignored files`}
                    value={fileQuery}
                    maxLength={256}
                    onChange={(event) => setFileQuery(event.target.value)}
                    onKeyDown={(event) => {
                      // Enter would otherwise submit the clone.
                      if (event.key === "Enter") event.preventDefault();
                      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                      if (event.key === "Escape" && (fileQuery || event.repeat)) {
                        event.preventDefault();
                        event.stopPropagation();
                        setFileQuery("");
                      }
                    }}
                    spellCheck={false}
                    autoComplete="off"
                  />
                ) : null}
                {ignoredFiles.error ? (
                  <p className="text-destructive-foreground text-xs">{ignoredFiles.error}</p>
                ) : files.length === 0 ? (
                  <p className="text-muted-foreground text-xs">
                    {ignoredFiles.loading
                      ? gt`Finding ignored files…`
                      : searching
                        ? gt`No ignored files match.`
                        : gt`No ignored files to copy.`}
                  </p>
                ) : (
                  <div className="max-h-52 overflow-y-auto rounded-md border">
                    {files.map((file) => (
                      <IgnoredFileRow
                        key={file.path}
                        file={file}
                        checked={selectedFiles.has(file.path)}
                        disabled={atSelectionLimit && !selectedFiles.has(file.path)}
                        onCheckedChange={(checked) => toggleFile(file, checked)}
                      />
                    ))}
                  </div>
                )}
                {ignoredFiles.truncated ? (
                  <p className="text-muted-foreground text-xs">
                    {canSearchFiles
                      ? gt`${plural(
                          { count: files.length },
                          {
                            one: part`Showing the first ${{ count: files.length }} files. Search to find the rest.`,
                            other: part`Showing the first ${{ count: files.length }} files. Search to find the rest.`,
                          },
                        )}`
                      : gt`${plural(
                          { count: files.length },
                          {
                            one: part`Showing the first ${{ count: files.length }} files.`,
                            other: part`Showing the first ${{ count: files.length }} files.`,
                          },
                        )}`}
                  </p>
                ) : null}
                <p className="text-muted-foreground text-xs">
                  <T>
                    Files are copied after the clone finishes. Folders git ignores whole, like
                    node_modules, are left out.
                  </T>
                </p>
              </div>
            ) : null}

            {error ? <p className="text-destructive-foreground text-sm">{error}</p> : null}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={unavailable || submitting}>
              {submitting
                ? gt`Starting…`
                : target
                  ? gt`Clone to ${{ machine: target.label }}`
                  : gt`Clone to machine`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function folderName(path: string): string {
  return path.split(/[\\/]/).findLast((segment) => segment.length > 0) ?? "";
}

/** Null when the repositories disagree, so each keeps its own URL until the user picks one. */
function sharedCloneProtocol(urls: readonly string[]): CloneProtocol | null {
  const [first = null, ...rest] = urls.map(cloneUrlProtocol);
  return rest.every((protocol) => protocol === first) ? first : null;
}

/** A listed file: `path` is what the dialog shows and selects it by. */
type IgnoredFileEntry = ProjectIgnoredFile & AddProjectFileCopy;

interface IgnoredFileSources {
  readonly files: readonly IgnoredFileEntry[];
  readonly truncated: boolean;
  readonly error: string | null;
  readonly loading: boolean;
}

const NO_IGNORED_FILES_ATOM = Atom.make<IgnoredFileSources>({
  files: [],
  truncated: false,
  error: null,
  loading: false,
});

interface IgnoredFileSourcesKey {
  readonly environmentId: EnvironmentId;
  readonly sources: ReadonlyArray<{
    readonly cwd: string;
    /** Set for a workspace member; shown before its files and its errors. */
    readonly label: string | null;
    readonly targetPrefix: string;
  }>;
  /** Server-side search; null lists everything. */
  readonly query: string | null;
}

/** A member that is listed but not cloned on the source errors alone; the others stay copyable. */
const ignoredFileSourcesAtom = Atom.family((key: string) => {
  const { environmentId, sources, query } = JSON.parse(key) as IgnoredFileSourcesKey;
  return Atom.make((get): IgnoredFileSources => {
    const results = sources.map((source) => ({
      source,
      result: get(
        projectEnvironment.listIgnoredFiles({
          environmentId,
          input: query ? { cwd: source.cwd, query } : { cwd: source.cwd },
        }),
      ),
    }));
    const lists = results.map(({ source, result }) => ({
      source,
      list: AsyncResult.getOrElse(result, () => null),
    }));
    return {
      files: lists.flatMap(({ source, list }) =>
        (list?.files ?? []).map((file) => ({
          ...file,
          path: source.label ? `${source.label}/${file.path}` : file.path,
          sourceCwd: source.cwd,
          relativePath: file.path,
          targetRelativePath: `${source.targetPrefix}${file.path}`,
        })),
      ),
      truncated: lists.some(({ list }) => list?.truncated),
      error:
        results
          .flatMap(({ source, result }) =>
            result._tag === "Failure"
              ? [
                  `${source.label ? `${source.label}: ` : ""}${formatEnvironmentQueryError(result.cause, mSource)}`,
                ]
              : [],
          )
          .join(" ") || null,
      loading: results.some(({ result }) => result._tag === "Initial"),
    };
  }).pipe(Atom.withLabel(`add-project-ignored-files:${key}`));
});

function defaultSelection(
  files: readonly IgnoredFileEntry[],
): ReadonlyMap<string, IgnoredFileEntry> {
  return new Map(
    files
      .filter(
        (file) => file.byteLength <= COPYABLE_FILE_MAX_BYTES && isDefaultCopiedFile(file.path),
      )
      .map((file) => [file.path, file]),
  );
}

function IgnoredFileRow({
  file,
  checked,
  disabled,
  onCheckedChange,
}: {
  file: ProjectIgnoredFile;
  checked: boolean;
  disabled: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const gt = useGT();
  const tooLarge = file.byteLength > COPYABLE_FILE_MAX_BYTES;
  return (
    <label className="flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-sm not-last:border-b has-disabled:cursor-not-allowed has-disabled:opacity-64">
      <Checkbox
        checked={checked}
        disabled={tooLarge || disabled}
        onCheckedChange={onCheckedChange}
      />
      <span className="min-w-0 flex-1 truncate font-mono text-xs">{file.path}</span>
      <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
        {tooLarge ? gt`Over 1 MB` : formatBytes(file.byteLength)}
      </span>
    </label>
  );
}
