#!/usr/bin/env node
// GitHub archives avoid npm scanning delays; output <output-dir>/<file>/ and publishable <file>.tgz
// for each package in NPM_LAUNCHER_PACKAGES.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import serverPackageJson from "../apps/server/package.json" with { type: "json" };

import { windowsSystemTar } from "./lib/windows-tar.ts";

// The same launcher under two names. npm refused unscoped `par3` as too similar to `path`,
// `tar` and others, so the short name is `par3-cli`.
// `file` is fixed so the scoped name doesn't nest output under `@paritylabs/`.
export const NPM_LAUNCHER_PACKAGES = [
  { name: "@paritylabs/par3", file: "t3" },
  { name: "par3-cli", file: "par3-cli" },
] as const;

const encodePackageJson = Schema.encodeEffect(fromJsonStringPretty(Schema.Unknown));

export class NpmLauncherCommandFailedError extends Schema.TaggedError<NpmLauncherCommandFailedError>()(
  "NpmLauncherCommandFailedError",
  { command: Schema.String, exitCode: Schema.Int },
) {
  override get message(): string {
    return `${this.command} exited with code ${this.exitCode}.`;
  }
}

/** engines requires import.meta.dirname and fetch. `t3code` is read back by npmReleaseDatabaseMigration. */
export function npmLauncherPackageManifest(
  name: string,
  version: string,
  databaseMigration: number,
) {
  return {
    name,
    version,
    description:
      "Par3 CLI. Downloads the self-contained executable for this platform from the GitHub Release.",
    license: serverPackageJson.license,
    // npm provenance requires the repository that runs the publishing workflow.
    repository: { type: "git", url: "git+https://github.com/Pho3niX90/par3.git" },
    // `npx <name>` runs only the bin named after the package; the scoped name resolves to `par3`.
    bin: {
      par3: "./bin/t3.mjs",
      p3: "./bin/t3.mjs",
      [name.replace(/^@[^/]+\//, "")]: "./bin/t3.mjs",
    },
    files: ["bin", "dist"],
    engines: { node: ">=20.11" },
    t3code: { databaseMigration },
  };
}

/** Highest id in the server's migration list. Par3 runs some of upstream's migrations under ids
 * other than the `NNN_Name.ts` file number, so the file names understate it. */
const latestServerMigrationId = Effect.fn("latestServerMigrationId")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const migrations = yield* fs.readFileString(
    yield* path.fromFileUrl(
      new URL("../apps/server/src/persistence/Migrations.ts", import.meta.url),
    ),
  );
  const ids = Array.from(
    migrations.matchAll(/^\s*\[\s*(\d+),\s*"\w+",\s*\(\) => import\(/gm),
    (match) => Number(match[1]),
  );
  return Math.max(0, ...ids);
});

const buildNpmLauncherPackage = Effect.fn("buildNpmLauncherPackage")(function* (input: {
  readonly name: string;
  readonly file: string;
  readonly version: string;
  readonly outputDir: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const sourceDir = yield* path.fromFileUrl(new URL("./npm-launcher/", import.meta.url));

  const scratch = yield* fs.makeTempDirectoryScoped({
    directory: input.outputDir,
    prefix: ".launcher-",
  });
  const stageDir = path.join(scratch, "package");
  yield* fs.makeDirectory(path.join(stageDir, "bin"), { recursive: true });
  yield* fs.makeDirectory(path.join(stageDir, "dist"));
  yield* fs.writeFileString(
    path.join(stageDir, "package.json"),
    `${yield* encodePackageJson(
      npmLauncherPackageManifest(input.name, input.version, yield* latestServerMigrationId()),
    )}
`,
  );
  yield* fs.copyFile(path.join(sourceDir, "t3.mjs"), path.join(stageDir, "bin/t3.mjs"));
  yield* fs.chmod(path.join(stageDir, "bin/t3.mjs"), 0o755);
  yield* fs.copyFile(path.join(sourceDir, "bin.mjs"), path.join(stageDir, "dist/bin.mjs"));
  const readme = yield* path.fromFileUrl(new URL("../apps/server/README.md", import.meta.url));
  if (yield* fs.exists(readme)) {
    yield* fs.copyFile(readme, path.join(stageDir, "README.md"));
  }

  const packageDir = path.join(input.outputDir, input.file);
  const tarball = path.join(input.outputDir, `${input.file}.tgz`);
  yield* fs.remove(tarball, { force: true });
  const tar = (yield* HostProcess.Platform) === "win32" ? windowsSystemTar() : "tar";
  // npm tarballs root everything under `package/`.
  const child = yield* spawner.spawn(
    ChildProcess.make(tar, ["-czf", tarball, "-C", scratch, "package"], {
      stdout: "inherit",
      stderr: "inherit",
    }),
  );
  const exitCode = Number(yield* child.exitCode);
  if (exitCode !== 0) {
    return yield* new NpmLauncherCommandFailedError({ command: `tar (${tarball})`, exitCode });
  }
  yield* fs.remove(packageDir, { recursive: true, force: true });
  yield* fs.rename(stageDir, packageDir);
  yield* Effect.log(`[npm-launcher] Wrote ${packageDir} and ${tarball}`);
  return { name: input.name, packageDir, tarball };
}, Effect.scoped);

export const buildNpmLauncher = Effect.fn("buildNpmLauncher")(function* (input: {
  readonly version: string;
  readonly outputDir: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(input.outputDir, { recursive: true });
  return yield* Effect.forEach(NPM_LAUNCHER_PACKAGES, (pkg) =>
    buildNpmLauncherPackage({ ...pkg, ...input }),
  );
});

const command = Command.make(
  "build-npm-launcher",
  {
    version: Flag.String("version").pipe(
      Flag.withDescription("Exact release version; the launcher downloads this version's archive."),
    ),
    outputDir: Flag.String("output-dir").pipe(Flag.withDefault("npm-packages")),
  },
  buildNpmLauncher,
).pipe(Command.withDescription("Build the Par3 npm launcher packages."));

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(Layer.mergeAll(Logger.layer([Logger.consolePretty()]), NodeServices.layer)),
    NodeRuntime.runMain,
  );
}
