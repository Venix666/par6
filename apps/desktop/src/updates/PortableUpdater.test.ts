// oxlint-disable effecttsgo/node-builtin-import -- Real files and a real process, as the updater uses them.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

import { makePortableUpdater, swapCommand } from "./PortableUpdater.ts";

const zip = "zip bytes";
const manifest = {
  build: 8,
  size: zip.length,
  sha256: NodeCrypto.createHash("sha256").update(zip).digest("hex"),
};

const run = (published: typeof manifest | undefined, body = zip) =>
  Effect.gen(function* () {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "par6-update-"));
    const events: Array<string> = [];
    const updater = makePortableUpdater({
      directory,
      build: 7,
      version: "1.0.0",
      fetch: async (url) =>
        url.endsWith(".zip")
          ? new Response(body)
          : new Response(JSON.stringify(published), { status: published ? 200 : 404 }),
      extract: async (_zip, staged) =>
        NodeFS.writeFileSync(NodePath.join(staged, "par6-build.json"), '{"build":8}'),
      install: () => {},
    });
    for (const name of ["update-available", "update-not-available", "update-downloaded"]) {
      yield* updater.on(name, () => events.push(name));
    }
    yield* updater.checkForUpdates(false);
    const downloaded = events.includes("update-available")
      ? yield* updater.downloadUpdate.pipe(Effect.result)
      : undefined;
    NodeFS.rmSync(directory, { recursive: true, force: true });
    return { events, failed: downloaded?._tag === "Failure" };
  }).pipe(Effect.scoped);

describe("PortableUpdater", () => {
  it.effect("offers only a newer published build and stages a verified download", () =>
    Effect.gen(function* () {
      expect(yield* run(undefined)).toEqual({ events: ["update-not-available"], failed: false });
      expect(yield* run({ ...manifest, build: 7 })).toEqual({
        events: ["update-not-available"],
        failed: false,
      });
      expect(yield* run(manifest)).toEqual({
        events: ["update-available", "update-downloaded"],
        failed: false,
      });
    }),
  );

  it.effect("discards a download that does not match the published hash", () =>
    Effect.gen(function* () {
      expect(yield* run(manifest, "zip bytez")).toEqual({
        events: ["update-available"],
        failed: true,
      });
    }),
  );

  // The app quits right after starting the script, so the launch itself needs proof on Windows.
  it.effect("starts the swap script from a folder with spaces", () =>
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) !== "win32") return;
      const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "par6 it's & "));
      const script = NodePath.join(directory, "apply.ps1");
      NodeFS.writeFileSync(
        script,
        "param($Target, $Source, [switch]$Relaunch)\nSet-Content -LiteralPath (Join-Path $Target 'ran.txt') $Source",
      );
      NodeChildProcess.spawn("cmd.exe", swapCommand(script, directory, "staged"), {
        stdio: "ignore",
        windowsHide: true,
      }).unref();
      const ran = NodePath.join(directory, "ran.txt");
      yield* Effect.promise(() =>
        vi.waitFor(() => expect(NodeFS.readFileSync(ran, "utf8").trim()).toBe("staged"), {
          timeout: 12_000,
          interval: 250,
        }),
      );
    }),
  );
});
