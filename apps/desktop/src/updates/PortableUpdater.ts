// oxlint-disable effecttsgo/node-builtin-import -- Streams, hashes and unpacks a build for the Windows swap script.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as ElectronUpdater from "../electron/ElectronUpdater.ts";

/** Fork releases only. Builds are never taken from an address the download itself names. */
const RELEASES = "https://github.com/Venix666/par6/releases";
const ZIP_NAME = "Par6-win-x64.zip";

const Manifest = Schema.Struct({
  build: Schema.Int,
  size: Schema.Int,
  sha256: Schema.String,
});
const decodeManifest = Schema.decodeUnknownSync(Schema.fromJsonString(Manifest));
const decodeStagedBuild = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ build: Schema.Int })),
);

export interface PortableUpdaterHost {
  /** The portable Par6 folder. */
  readonly directory: string;
  readonly build: number;
  readonly version: string;
  readonly fetch: (url: string, signal: AbortSignal) => Promise<Response>;
  readonly extract: (zipPath: string, directory: string, signal: AbortSignal) => Promise<void>;
  /** Starts the swap script, which waits for this app to exit. */
  readonly install: (scriptPath: string, directory: string, stagedPath: string) => void;
}

/** Serves portable Par6 through the same interface as electron-updater, so the update UI is shared. */
export function makePortableUpdater(host: PortableUpdaterHost) {
  const updates = NodePath.join(host.directory, "data", "updates");
  const zipPath = NodePath.join(updates, ZIP_NAME);
  const staged = NodePath.join(updates, "staged");
  const listeners = new Map<string, Set<(...args: ReadonlyArray<unknown>) => void>>();
  const emit = (event: string, value?: unknown) =>
    listeners.get(event)?.forEach((listener) => listener(value));
  let offered: typeof Manifest.Type | undefined;

  const versionOf = (build: number) => `${host.version}+build.${build}`;

  const check = async (signal: AbortSignal) => {
    const response = await host.fetch(`${RELEASES}/latest/download/par6-update.json`, signal);
    // Nothing published yet.
    if (response.status === 404) return emit("update-not-available");
    if (!response.ok) throw new Error(`Update check failed with HTTP ${response.status}.`);
    const manifest = decodeManifest(await response.text());
    if (manifest.build <= host.build) return emit("update-not-available");
    offered = manifest;
    emit("update-available", { version: versionOf(manifest.build) });
  };

  const download = async (manifest: typeof Manifest.Type, signal: AbortSignal) => {
    const response = await host.fetch(
      `${RELEASES}/download/par6-build-${manifest.build}/${ZIP_NAME}`,
      signal,
    );
    if (!response.ok || !response.body) {
      throw new Error(`Update download failed with HTTP ${response.status}.`);
    }
    await NodeFS.promises.rm(staged, { recursive: true, force: true });
    await NodeFS.promises.mkdir(staged, { recursive: true });
    const hash = NodeCrypto.createHash("sha256");
    let received = 0;
    const file = await NodeFS.promises.open(zipPath, "w");
    try {
      for await (const chunk of response.body) {
        hash.update(chunk);
        await file.writeFile(chunk);
        received += chunk.byteLength;
        emit("download-progress", { percent: Math.min(100, (received / manifest.size) * 100) });
      }
    } finally {
      await file.close();
    }
    if (received !== manifest.size || hash.digest("hex") !== manifest.sha256.toLowerCase()) {
      await NodeFS.promises.rm(zipPath, { force: true });
      throw new Error("The download does not match the published build and was discarded.");
    }
    await host.extract(zipPath, staged, signal);
    const { build } = decodeStagedBuild(
      await NodeFS.promises.readFile(NodePath.join(staged, "par6-build.json"), "utf8"),
    );
    if (build !== manifest.build) throw new Error("The download contains a different build.");
    await NodeFS.promises.rm(zipPath, { force: true });
    emit("update-downloaded", {
      version: versionOf(build),
      downloadedFile: NodePath.join(staged, "Par6.exe"),
    });
  };

  // Feed, channel and proxy settings belong to electron-updater; this feed has one track.
  const ignore = () => Effect.void;

  return ElectronUpdater.ElectronUpdater.of({
    setFeedURL: ignore,
    setAutoDownload: ignore,
    setAutoInstallOnAppQuit: ignore,
    setChannel: ignore,
    setAllowPrerelease: ignore,
    allowDowngrade: Effect.succeed(false),
    setAllowDowngrade: ignore,
    setFullChangelog: ignore,
    setDisableDifferentialDownload: ignore,
    setProxy: ignore,
    checkForUpdates: Effect.fn("PortableUpdater.checkForUpdates")(function* () {
      yield* Effect.tryPromise({
        try: check,
        catch: (cause) =>
          new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({ channel: null, cause }),
      });
    }),
    downloadUpdate: Effect.tryPromise({
      try: (signal) => {
        if (!offered) throw new Error("No update has been found yet.");
        return download(offered, signal);
      },
      catch: (cause) =>
        new ElectronUpdater.ElectronUpdaterDownloadUpdateError({ channel: null, cause }),
    }),
    prepareInstall: Effect.void,
    quitAndInstall: Effect.fn("PortableUpdater.quitAndInstall")(function* ({
      isSilent,
      isForceRunAfter,
    }) {
      yield* Effect.try({
        try: () => {
          // The script must run from outside the files it replaces.
          const script = NodePath.join(updates, "apply.ps1");
          NodeFS.copyFileSync(NodePath.join(staged, "apply-update.ps1"), script);
          host.install(script, host.directory, staged);
        },
        catch: (cause) =>
          new ElectronUpdater.ElectronUpdaterQuitAndInstallError({
            channel: null,
            isSilent,
            isForceRunAfter,
            cause,
          }),
      });
    }),
    on: Effect.fn("PortableUpdater.on")(function* (eventName, listener) {
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const set = listeners.get(eventName) ?? new Set();
          listeners.set(eventName, set.add(listener as never));
        }),
        () => Effect.sync(() => void listeners.get(eventName)?.delete(listener as never)),
      );
    }),
  });
}

/** PowerShell takes the whole command encoded, so no path needs shell quoting. */
export function swapCommand(script: string, directory: string, stagedPath: string) {
  const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
  const command = `& ${quote(script)} -Target ${quote(directory)} -Source ${quote(stagedPath)} -Relaunch`;
  // `start` gives the script its own process, so it outlives the app.
  return [
    "/d",
    "/c",
    "start",
    "",
    "/min",
    "powershell.exe",
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-EncodedCommand",
    Buffer.from(command, "utf16le").toString("base64"),
  ];
}

export const layer = (build: number) =>
  Layer.sync(ElectronUpdater.ElectronUpdater, () =>
    makePortableUpdater({
      directory: NodePath.dirname(process.execPath),
      build,
      version: Electron.app.getVersion(),
      fetch: (url, signal) => Electron.net.fetch(url, { signal, cache: "no-store" }),
      extract: (zipPath, directory, signal) =>
        new Promise((resolve, reject) => {
          // Windows' own tar reads zip files; another tar on PATH may not.
          const tar = NodePath.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
          NodeChildProcess.execFile(tar, ["-xf", zipPath, "-C", directory], { signal }, (error) =>
            error ? reject(error) : resolve(),
          );
        }),
      install: (script, directory, stagedPath) => {
        NodeChildProcess.spawn("cmd.exe", swapCommand(script, directory, stagedPath), {
          cwd: NodePath.dirname(script),
          stdio: "ignore",
          windowsHide: true,
        }).unref();
        Electron.app.quit();
      },
    }),
  );
