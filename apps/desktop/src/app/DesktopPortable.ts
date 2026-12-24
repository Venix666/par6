// oxlint-disable effecttsgo/node-builtin-import -- runs synchronously before any app service exists.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Electron from "electron";

/** A file beside the executable turns that copy into a self-contained Par6 (fork only). */
const PORTABLE_MARKER = "par6-portable";
/** Written by the fork's build workflow; portable updates compare this number. */
const BUILD_FILE = "par6-build.json";

/** Keeps everything in `data/` beside the app, so an installed Par3 is never read or changed. */
export function applyPortableMode(
  env: NodeJS.ProcessEnv,
  executablePath: string,
  exists: (path: string) => boolean = NodeFS.existsSync,
  readBuild: (path: string) => number | undefined = readPortableBuild,
): void {
  const directory = NodePath.dirname(executablePath);
  if (!exists(NodePath.join(directory, PORTABLE_MARKER))) {
    delete env.T3CODE_DESKTOP_PORTABLE;
    return;
  }
  env.T3CODE_DESKTOP_PORTABLE = "true";
  env.T3CODE_HOME = NodePath.join(directory, "data");
  const build = readBuild(NodePath.join(directory, BUILD_FILE));
  if (build === undefined) {
    // electron-updater would install Par3's installer, so an unnumbered copy never updates.
    env.T3CODE_DISABLE_AUTO_UPDATE = "true";
    delete env.T3CODE_DESKTOP_PORTABLE_BUILD;
  } else {
    env.T3CODE_DESKTOP_PORTABLE_BUILD = String(build);
  }
}

function readPortableBuild(path: string): number | undefined {
  try {
    const { build } = JSON.parse(NodeFS.readFileSync(path, "utf8")) as { build?: unknown };
    return typeof build === "number" && Number.isInteger(build) && build > 0 ? build : undefined;
  } catch {
    return undefined;
  }
}

/** For libraries that claim an OS link scheme as a side effect of being set up. */
export function withoutProtocolRegistration<A>(run: () => A): A {
  const register = Electron.app.setAsDefaultProtocolClient;
  Electron.app.setAsDefaultProtocolClient = () => false;
  try {
    return run();
  } finally {
    Electron.app.setAsDefaultProtocolClient = register;
  }
}
