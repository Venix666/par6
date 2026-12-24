// oxlint-disable effecttsgo/node-builtin-import -- runs synchronously before any app service exists.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Electron from "electron";

/** A file beside the executable turns that copy into a self-contained Par6 (fork only). */
const PORTABLE_MARKER = "par6-portable";

/** Keeps everything in `data/` beside the app, so an installed Par3 is never read or changed. */
export function applyPortableMode(
  env: NodeJS.ProcessEnv,
  executablePath: string,
  exists: (path: string) => boolean = NodeFS.existsSync,
): void {
  const directory = NodePath.dirname(executablePath);
  if (!exists(NodePath.join(directory, PORTABLE_MARKER))) {
    delete env.T3CODE_DESKTOP_PORTABLE;
    return;
  }
  env.T3CODE_DESKTOP_PORTABLE = "true";
  env.T3CODE_HOME = NodePath.join(directory, "data");
  // The update feed serves the installer, which would replace the installed app.
  env.T3CODE_DISABLE_AUTO_UPDATE = "true";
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
