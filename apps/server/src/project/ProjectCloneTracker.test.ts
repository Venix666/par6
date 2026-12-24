import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  OrchestrationDispatchCommandError,
  PAR3_PROJECT_FILE_SCHEMA_URL,
  type ProjectCloneSnapshot,
  ProjectId,
  projectCloneProgressSummary,
  type SourceControlCloneProtocol,
  SourceControlProviderKind,
  SourceControlRepositoryError,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as ProjectCloneTracker from "./ProjectCloneTracker.ts";
import { ProjectConflictError } from "./ProjectService.ts";

const projectId = ProjectId.make("project-1");
const startInput = {
  projectId,
  title: "t3code",
  createdAt: "2026-01-01T00:00:00.000Z",
  remoteUrl: "git@github.com:octocat/t3code.git",
  destinationPath: "/workspace/t3code",
};

function makeRepositoryService(
  overrides: Partial<SourceControlRepositoryService.SourceControlRepositoryService["Service"]> = {},
) {
  return Layer.succeed(
    SourceControlRepositoryService.SourceControlRepositoryService,
    SourceControlRepositoryService.SourceControlRepositoryService.of({
      lookupRepository: () => Effect.die("unused in ProjectCloneTracker tests"),
      prepareClone: (input) =>
        Effect.succeed({
          destinationPath: input.destinationPath,
          remoteUrl: (input.remoteUrl ?? "").replace("user:s3cret@", ""),
          cloneUrl: input.remoteUrl ?? "",
          repository: null,
        }),
      cloneRepository: (input) =>
        Effect.succeed({
          cwd: input.destinationPath,
          remoteUrl: input.remoteUrl ?? "",
          repository: null,
        }),
      discardClone: () => Effect.void,
      publishRepository: () => Effect.die("unused in ProjectCloneTracker tests"),
      publishHost: () => Effect.die("unused in ProjectCloneTracker tests"),
      ...overrides,
    }),
  );
}

function makeHarness(options?: {
  readonly prepare?: SourceControlRepositoryService.SourceControlRepositoryService["Service"]["prepareClone"];
  readonly clone?: SourceControlRepositoryService.SourceControlRepositoryService["Service"]["cloneRepository"];
}) {
  const created: Array<{ projectId: ProjectId; workspaceRoot: string }> = [];
  const cloned: Array<ProjectId> = [];
  const discarded: Array<string> = [];
  const hooks: ProjectCloneTracker.ProjectCloneHooks = {
    createProject: (input) =>
      Effect.sync(() => {
        created.push({ projectId: input.projectId, workspaceRoot: input.workspaceRoot });
      }),
    onCloned: (input) => Effect.sync(() => void cloned.push(input.projectId)),
  };
  const layer = ProjectCloneTracker.layer.pipe(
    Layer.provide(
      makeRepositoryService({
        ...(options?.prepare === undefined ? {} : { prepareClone: options.prepare }),
        ...(options?.clone === undefined ? {} : { cloneRepository: options.clone }),
        discardClone: (destination) => Effect.sync(() => void discarded.push(destination)),
      }),
    ),
    Layer.provideMerge(NodeServices.layer),
  );
  return { layer, hooks, created, cloned, discarded };
}

const awaitPhase = (
  tracker: ProjectCloneTracker.ProjectCloneTracker["Service"],
  id: ProjectId,
  phase: ProjectCloneSnapshot["phase"],
) =>
  tracker.stream.pipe(
    Stream.map((clones) => clones.find((clone) => clone.projectId === id)),
    Stream.filter((clone): clone is ProjectCloneSnapshot => clone?.phase === phase),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

const hangingClone = () => {
  const started = Deferred.makeUnsafe<void>();
  return {
    started,
    clone: () => Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
  };
};

describe("ProjectCloneTracker", () => {
  it.effect("creates the project first and reports the clone through the stream", () => {
    const progressed = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();
    const harness = makeHarness({
      clone: (input, options) =>
        Effect.gen(function* () {
          yield* (
            options?.onProgress?.({ stage: "receiving", percent: 40, detail: "1 MiB" }) ??
            Effect.void
          );
          yield* Deferred.succeed(progressed, undefined);
          yield* Deferred.await(release);
          return { cwd: input.destinationPath, remoteUrl: input.remoteUrl ?? "", repository: null };
        }),
    });
    return Effect.gen(function* () {
      const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
      const collected = yield* tracker.stream.pipe(
        Stream.takeUntil((clones) => clones[0]?.phase === "done"),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      );

      const result = yield* tracker.start(startInput, harness.hooks);
      expect(result.cwd).toBe("/workspace/t3code");
      expect(harness.created).toEqual([{ projectId, workspaceRoot: "/workspace/t3code" }]);

      yield* Deferred.await(progressed);
      const running = yield* tracker.get(projectId);
      expect(running).toMatchObject({ phase: "running", stage: "receiving", percent: 40 });

      yield* Deferred.succeed(release, undefined);
      const lists = yield* Fiber.join(collected);
      const final = lists.at(-1)?.[0];
      expect(final).toMatchObject({ phase: "done", percent: 100 });
      expect(harness.cloned).toEqual([projectId]);

      yield* TestClock.adjust("31 seconds");
      expect(yield* tracker.get(projectId)).toBeNull();
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("keeps a failed clone with git's own explanation and retries it", () => {
    const protocols: Array<SourceControlCloneProtocol | undefined> = [];
    const harness = makeHarness({
      clone: (input) =>
        Effect.suspend(() => {
          protocols.push(input.protocol);
          return protocols.length === 1
            ? Effect.fail(
                new SourceControlRepositoryError({
                  operation: "cloneRepository",
                  provider: SourceControlProviderKind.make("unknown"),
                  detail: "fatal: repository not found",
                }),
              )
            : Effect.succeed({
                cwd: input.destinationPath,
                remoteUrl: input.remoteUrl ?? "",
                repository: null,
              });
        }),
    });
    return Effect.gen(function* () {
      const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
      yield* tracker.start({ ...startInput, protocol: "ssh" }, harness.hooks);
      const failed = yield* awaitPhase(tracker, projectId, "failed");
      expect(failed).toMatchObject({ phase: "failed", error: "fatal: repository not found" });

      expect(yield* tracker.retry(projectId)).toBe(true);
      expect(harness.discarded).toEqual(["/workspace/t3code"]);
      expect((yield* awaitPhase(tracker, projectId, "done")).phase).toBe("done");
      expect(protocols).toEqual(["ssh", "ssh"]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("clamps a long failure without splitting an emoji", () => {
    const detail = `${"a".repeat(997)}👍🏽b`;
    const harness = makeHarness({
      clone: () =>
        Effect.fail(
          new SourceControlRepositoryError({
            operation: "cloneRepository",
            provider: SourceControlProviderKind.make("unknown"),
            detail,
          }),
        ),
    });
    return Effect.gen(function* () {
      const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
      yield* tracker.start(startInput, harness.hooks);
      expect((yield* awaitPhase(tracker, projectId, "failed")).error).toBe(`${"a".repeat(997)}…`);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("cancel interrupts the clone and removes the partial checkout", () => {
    const hanging = hangingClone();
    const harness = makeHarness({ clone: hanging.clone });
    return Effect.gen(function* () {
      const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
      yield* tracker.start(startInput, harness.hooks);
      yield* Deferred.await(hanging.started);

      expect(yield* tracker.cancel(projectId)).toBe(true);
      expect((yield* tracker.get(projectId))?.phase).toBe("cancelled");
      expect(harness.discarded).toEqual(["/workspace/t3code"]);
      expect(yield* tracker.cancel(projectId)).toBe(false);
      expect(yield* tracker.retry(projectId)).toBe(true);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("reports done only after the project settles, and a late cancel keeps it", () => {
    const settling = Deferred.makeUnsafe<void>();
    const settled = Deferred.makeUnsafe<void>();
    const subdirectories: Array<string | null> = [];
    const harness = makeHarness();
    const hooks: ProjectCloneTracker.ProjectCloneHooks = {
      ...harness.hooks,
      onCloned: (input) =>
        Effect.gen(function* () {
          subdirectories.push(input.subdirectory);
          yield* Deferred.succeed(settling, undefined);
          yield* Deferred.await(settled);
        }),
    };
    return Effect.gen(function* () {
      const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
      yield* tracker.start({ ...startInput, subdirectory: "apps/web" }, hooks);
      yield* Deferred.await(settling);
      expect(subdirectories).toEqual(["apps/web"]);
      expect((yield* tracker.get(projectId))?.phase).toBe("running");

      const cancelled = yield* tracker
        .cancel(projectId)
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.succeed(settled, undefined);
      expect(yield* Fiber.join(cancelled)).toBe(true);
      expect((yield* tracker.get(projectId))?.phase).toBe("done");
      expect(harness.discarded).toEqual([]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("hands git the credential-bearing URL while snapshots carry the redacted one", () => {
    const cloneUrls: Array<string> = [];
    const harness = makeHarness({
      prepare: (input) =>
        Effect.succeed({
          destinationPath: input.destinationPath,
          remoteUrl: "https://github.com/octocat/t3code.git",
          cloneUrl: "https://user:s3cret@github.com/octocat/t3code.git",
          repository: null,
        }),
      clone: (input) =>
        Effect.sync(() => {
          cloneUrls.push(input.remoteUrl ?? "");
          return { cwd: input.destinationPath, remoteUrl: "", repository: null };
        }),
    });
    return Effect.gen(function* () {
      const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
      const result = yield* tracker.start(startInput, harness.hooks);
      yield* awaitPhase(tracker, projectId, "done");
      expect(result.remoteUrl).toBe("https://github.com/octocat/t3code.git");
      expect(cloneUrls).toEqual(["https://user:s3cret@github.com/octocat/t3code.git"]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("discard forgets a project's clone when the project is deleted", () => {
    const hanging = hangingClone();
    const harness = makeHarness({ clone: hanging.clone });
    return Effect.gen(function* () {
      const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
      yield* tracker.start(startInput, harness.hooks);
      yield* Deferred.await(hanging.started);
      yield* tracker.discard(projectId);
      expect(yield* tracker.get(projectId)).toBeNull();
      expect(harness.discarded).toEqual(["/workspace/t3code"]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("a fresh clone into a failed clone's destination supersedes it", () => {
    let attempts = 0;
    const harness = makeHarness({
      clone: (input) =>
        Effect.suspend(() =>
          ++attempts === 1
            ? Effect.fail(
                new SourceControlRepositoryError({
                  operation: "cloneRepository",
                  provider: SourceControlProviderKind.make("unknown"),
                  detail: "fatal: repository not found",
                }),
              )
            : Effect.succeed({
                cwd: input.destinationPath,
                remoteUrl: input.remoteUrl ?? "",
                repository: null,
              }),
        ),
    });
    // The failed clone's project still owns the destination.
    const conflictingHooks: ProjectCloneTracker.ProjectCloneHooks = {
      ...harness.hooks,
      createProject: (input) =>
        Effect.fail(
          new ProjectConflictError({
            projectId: input.projectId,
            workspaceRoot: input.workspaceRoot,
            conflictingProjectId: projectId,
          }),
        ),
    };
    return Effect.gen(function* () {
      const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
      yield* tracker.start(startInput, harness.hooks);
      expect((yield* awaitPhase(tracker, projectId, "failed")).phase).toBe("failed");

      const second = ProjectId.make("project-2");
      const result = yield* tracker.start({ ...startInput, projectId: second }, conflictingHooks);
      expect(result.projectId).toBe(projectId);
      expect((yield* awaitPhase(tracker, projectId, "done")).phase).toBe("done");
      expect(yield* tracker.get(second)).toBeNull();
      expect(harness.cloned).toEqual([projectId]);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("refuses a second clone into a destination that is still cloning", () => {
    const hanging = hangingClone();
    const harness = makeHarness({ clone: hanging.clone });
    return Effect.gen(function* () {
      const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
      yield* tracker.start(startInput, harness.hooks);
      yield* Deferred.await(hanging.started);
      const error = yield* Effect.flip(
        tracker.start({ ...startInput, projectId: ProjectId.make("project-2") }, harness.hooks),
      );
      expect(error.message).toContain("already in progress");
      expect((yield* tracker.get(projectId))?.phase).toBe("running");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("does not create a project when the clone cannot be prepared", () => {
    const harness = makeHarness({
      prepare: () =>
        Effect.fail(
          new SourceControlRepositoryError({
            operation: "cloneRepository",
            provider: SourceControlProviderKind.make("unknown"),
            detail: "Destination path already exists and is not empty.",
          }),
        ),
    });
    return Effect.gen(function* () {
      const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
      const error = yield* Effect.flip(tracker.start(startInput, harness.hooks));
      expect(error.message).toContain("not empty");
      expect(harness.created).toEqual([]);
      expect(yield* tracker.get(projectId)).toBeNull();
    }).pipe(Effect.provide(harness.layer));
  });
});

describe("ProjectCloneTracker workspace clones", () => {
  const repositories = [
    { path: "api", remoteUrl: "https://user:s3cret@github.com/acme/api.git" },
    { path: "web", remoteUrl: "git@github.com:acme/web.git" },
    { path: "libs/core", remoteUrl: "git@github.com:acme/core.git" },
  ];
  const workspaceInput = (destinationPath: string) => ({
    projectId,
    title: "acme",
    createdAt: "2026-01-01T00:00:00.000Z",
    destinationPath,
    repositories,
  });
  const memberFolder = (destination: string, root: string) => destination.slice(root.length + 1);
  const repositoryError = (detail: string) =>
    new SourceControlRepositoryError({
      operation: "cloneRepository",
      provider: SourceControlProviderKind.make("unknown"),
      detail,
    });
  const makeRoot = FileSystem.FileSystem.pipe(
    Effect.flatMap((fs) =>
      fs
        .makeTempDirectoryScoped()
        .pipe(Effect.map((directory) => ({ fs, root: `${directory}/acme` }))),
    ),
  );

  it.effect("writes the manifest first, then clones each member in order", () => {
    const cloneOrder: Array<string> = [];
    const manifestAtFirstClone = Deferred.makeUnsafe<string>();
    const gates = [Deferred.makeUnsafe<void>(), Deferred.makeUnsafe<void>()] as const;
    let root = "";
    const harness = makeHarness({
      clone: (input, options) =>
        Effect.gen(function* () {
          const member = memberFolder(input.destinationPath, root);
          cloneOrder.push(member);
          yield* (
            options?.onProgress?.({ stage: "receiving", percent: 10, detail: null }) ?? Effect.void
          );
          if (cloneOrder.length === 1) {
            const fs = yield* FileSystem.FileSystem;
            const manifest = yield* fs.readFileString(`${root}/par3.json`).pipe(Effect.orDie);
            yield* Deferred.succeed(manifestAtFirstClone, manifest);
          }
          const gate = gates[cloneOrder.length - 1];
          if (gate) yield* Deferred.await(gate);
          return { cwd: input.destinationPath, remoteUrl: input.remoteUrl ?? "", repository: null };
        }).pipe(Effect.provide(NodeServices.layer)),
    });
    return Effect.gen(function* () {
      const created = yield* makeRoot;
      root = created.root;
      const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
      const result = yield* tracker.start(workspaceInput(root), harness.hooks);
      expect(result.cwd).toBe(root);
      expect(harness.created).toEqual([{ projectId, workspaceRoot: root }]);

      expect(JSON.parse(yield* Deferred.await(manifestAtFirstClone))).toEqual({
        $schema: PAR3_PROJECT_FILE_SCHEMA_URL,
        repositories: [
          { path: "api", url: "https://github.com/acme/api.git" },
          { path: "web", url: "git@github.com:acme/web.git" },
          { path: "libs/core", url: "git@github.com:acme/core.git" },
        ],
      });
      const first = yield* tracker.get(projectId);
      expect(first).toMatchObject({
        phase: "running",
        destinationPath: root,
        remoteUrl: "https://github.com/acme/api.git",
        member: { path: "api", index: 1, count: 3 },
      });
      expect(projectCloneProgressSummary(first!)).toBe("api (1/3) · Receiving objects · 10%");

      yield* Deferred.succeed(gates[0], undefined);
      yield* Effect.yieldNow;
      expect(yield* tracker.get(projectId)).toMatchObject({
        phase: "running",
        remoteUrl: "git@github.com:acme/web.git",
        member: { path: "web", index: 2, count: 3 },
      });
      expect(harness.cloned).toEqual([]);

      yield* Deferred.succeed(gates[1], undefined);
      yield* Effect.yieldNow;
      expect((yield* tracker.get(projectId))?.phase).toBe("done");
      expect(cloneOrder).toEqual(["api", "web", "libs/core"]);
      expect(harness.cloned).toEqual([projectId]);
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

  it.effect("a failing member names itself, and retry resumes from it", () => {
    const attempts: Array<string> = [];
    let root = "";
    const harness = makeHarness({
      clone: (input) =>
        Effect.suspend(() => {
          const member = memberFolder(input.destinationPath, root);
          attempts.push(member);
          return member === "web" && attempts.filter((name) => name === "web").length === 1
            ? Effect.fail(repositoryError("fatal: repository not found"))
            : Effect.succeed({
                cwd: input.destinationPath,
                remoteUrl: input.remoteUrl ?? "",
                repository: null,
              });
        }),
    });
    return Effect.gen(function* () {
      root = (yield* makeRoot).root;
      const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
      yield* tracker.start(workspaceInput(root), harness.hooks);
      yield* awaitPhase(tracker, projectId, "failed");
      expect(yield* tracker.get(projectId)).toMatchObject({
        phase: "failed",
        error: "web: fatal: repository not found",
        member: { path: "web", index: 2, count: 3 },
      });
      expect(attempts).toEqual(["api", "web"]);
      expect(harness.cloned).toEqual([]);

      expect(yield* tracker.retry(projectId)).toBe(true);
      expect(harness.discarded).toEqual([`${root}/web`]);
      expect((yield* awaitPhase(tracker, projectId, "done")).phase).toBe("done");
      expect(attempts).toEqual(["api", "web", "web", "libs/core"]);
      expect(harness.cloned).toEqual([projectId]);
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

  it.effect("cancel removes only the member in progress", () => {
    let root = "";
    const webStarted = Deferred.makeUnsafe<void>();
    const harness = makeHarness({
      clone: (input) =>
        memberFolder(input.destinationPath, root) === "web"
          ? Deferred.succeed(webStarted, undefined).pipe(Effect.andThen(Effect.never))
          : Effect.succeed({
              cwd: input.destinationPath,
              remoteUrl: input.remoteUrl ?? "",
              repository: null,
            }),
    });
    return Effect.gen(function* () {
      const created = yield* makeRoot;
      root = created.root;
      const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
      yield* tracker.start(workspaceInput(root), harness.hooks);
      yield* Deferred.await(webStarted);
      expect((yield* tracker.get(projectId))?.member?.path).toBe("web");

      expect(yield* tracker.cancel(projectId)).toBe(true);
      expect((yield* tracker.get(projectId))?.phase).toBe("cancelled");
      expect(harness.discarded).toEqual([`${root}/web`]);
      expect(yield* created.fs.exists(`${root}/par3.json`)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

  it.effect("rejects a workspace that also names a remote, or repeats a path", () => {
    const harness = makeHarness();
    return Effect.gen(function* () {
      const { root } = yield* makeRoot;
      const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
      const invalid = [
        { ...workspaceInput(root), remoteUrl: "git@github.com:acme/api.git" },
        { ...workspaceInput(root), repositories: [repositories[0]!, repositories[0]!] },
      ];
      for (const input of invalid) {
        const error = yield* Effect.flip(tracker.start(input, harness.hooks));
        expect(error._tag).toBe("SourceControlRepositoryError");
      }
      expect(harness.created).toEqual([]);
      expect(yield* tracker.get(projectId)).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

  it.effect("removes the manifest when the project cannot be created", () => {
    const harness = makeHarness();
    const hooks: ProjectCloneTracker.ProjectCloneHooks = {
      ...harness.hooks,
      createProject: () =>
        Effect.fail(new OrchestrationDispatchCommandError({ message: "workspace root exists" })),
    };
    return Effect.gen(function* () {
      const { fs, root } = yield* makeRoot;
      const tracker = yield* ProjectCloneTracker.ProjectCloneTracker;
      yield* Effect.flip(tracker.start(workspaceInput(root), hooks));
      expect(yield* fs.exists(`${root}/par3.json`)).toBe(false);
      expect(yield* tracker.get(projectId)).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });
});
