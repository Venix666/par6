// oxlint-disable effecttsgo/node-builtin-import -- Dedicated Windows FFI worker runs in an isolated child process with ELECTRON_RUN_AS_NODE.
// oxlint-disable effecttsgo/global-timers -- Worker IPC deadlines run outside Effect fibers.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

import {
  type ComputerUseDisplay,
  ComputerUseError,
  type ComputerUseErrorCode,
  type ComputerUseWindow,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { rawAsset } from "../rawAsset.ts";
import { ComputerUseDriver, makeUnsupportedDriver } from "./ComputerUseDriver.ts";

const WORKER_RPC_TIMEOUT_MS = 25_000;
const WORKER_STARTUP_TIMEOUT_MS = 10_000;

const requireForKoffi = NodeModule.createRequire(import.meta.url);
const workerSource = rawAsset("computerUse/windowsComputerUseWorker.raw.cjs");

function materializeWorkerScript(): string {
  const digest = NodeCrypto.createHash("sha256").update(workerSource).digest("hex").slice(0, 16);
  const scriptPath = NodePath.join(NodeOS.tmpdir(), `par3-computer-use-worker-${digest}.cjs`);
  if (!NodeFS.existsSync(scriptPath)) {
    NodeFS.writeFileSync(scriptPath, workerSource, { encoding: "utf8", mode: 0o600 });
  }
  return scriptPath;
}

interface PendingCall {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: ComputerUseError) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

const VALID_ERROR_CODES: ReadonlySet<string> = new Set([
  "disabled",
  "thread_disabled",
  "sidekick_denied",
  "outside_client_denied",
  "controller_busy",
  "approval_denied",
  "approval_timeout",
  "emergency_stopped",
  "elevated_window",
  "window_not_focused",
  "unsupported_platform",
  "invalid_input",
  "driver_error",
]);

function normalizeErrorCode(code: unknown): ComputerUseErrorCode {
  return typeof code === "string" && VALID_ERROR_CODES.has(code)
    ? (code as ComputerUseErrorCode)
    : "driver_error";
}

class WindowsWorkerClient {
  private child: NodeChildProcess.ChildProcess | null = null;
  private readyPromise: Promise<void> | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingCall>();
  private hotkeyShortcut: string | null = null;
  private hotkeyCallback: ((reason: string) => void) | null = null;
  private disposed = false;

  private readonly koffiModulePath: string;

  constructor(koffiModulePath: string) {
    this.koffiModulePath = koffiModulePath;
  }

  private rejectAllPending(error: ComputerUseError) {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(error);
    }
  }

  private ensureWorker(): Promise<void> {
    if (this.disposed) {
      return Promise.reject(
        new ComputerUseError({
          code: "driver_error",
          reason: "Windows computer-use worker has been shut down.",
        }),
      );
    }
    if (this.child && this.child.exitCode === null && !this.child.killed && this.readyPromise) {
      return this.readyPromise;
    }

    const scriptPath = materializeWorkerScript();
    const child = NodeChildProcess.spawn(process.execPath, [scriptPath], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        T3_KOFFI_MODULE_PATH: this.koffiModulePath,
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;

    const readyPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      const startupTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill();
        reject(
          new ComputerUseError({
            code: "driver_error",
            reason: "Windows computer-use worker timed out during startup.",
          }),
        );
      }, WORKER_STARTUP_TIMEOUT_MS);

      const stderrChunks: Array<string> = [];
      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", (chunk: string) => {
        if (stderrChunks.length < 20) stderrChunks.push(chunk);
      });

      const rl = NodeReadline.createInterface({
        input: child.stdout!,
        crlfDelay: Infinity,
      });

      rl.on("line", (line) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(line) as Record<string, unknown>;
        } catch {
          return;
        }
        if (msg.event === "ready") {
          if (!settled) {
            settled = true;
            clearTimeout(startupTimer);
            resolve();
          }
          return;
        }
        if (msg.event === "emergency_stop") {
          const reason =
            typeof msg.reason === "string" ? msg.reason : "Global emergency-stop hotkey pressed.";
          this.hotkeyCallback?.(reason);
          return;
        }
        const id = typeof msg.id === "number" ? msg.id : null;
        if (id === null) return;
        const entry = this.pending.get(id);
        if (!entry) return;
        clearTimeout(entry.timer);
        this.pending.delete(id);
        if (msg.ok === true) {
          entry.resolve(msg.result);
        } else {
          entry.reject(
            new ComputerUseError({
              code: normalizeErrorCode(msg.code),
              reason:
                typeof msg.reason === "string"
                  ? msg.reason
                  : "Windows computer-use worker operation failed.",
            }),
          );
        }
      });

      const handleExit = (detail: string) => {
        rl.close();
        if (this.child === child) {
          this.child = null;
          this.readyPromise = null;
        }
        const error = new ComputerUseError({
          code: "driver_error",
          reason: detail,
        });
        if (!settled) {
          settled = true;
          clearTimeout(startupTimer);
          reject(error);
        }
        this.rejectAllPending(error);
      };

      child.once("error", (err) => {
        handleExit(`Windows computer-use worker failed to start: ${err.message}`);
      });
      child.once("exit", (code, signal) => {
        const stderr = stderrChunks.join("").trim();
        const suffix = stderr ? ` (${stderr.slice(0, 300)})` : "";
        handleExit(
          `Windows computer-use worker exited unexpectedly (code=${code ?? "null"}, signal=${signal ?? "null"})${suffix}`,
        );
      });
    });

    this.readyPromise = readyPromise;
    return readyPromise.then(async () => {
      if (this.hotkeyShortcut) {
        await this.callRaw("registerEmergencyStopHotkey", { shortcut: this.hotkeyShortcut }).catch(
          () => {},
        );
      }
    });
  }

  private callRaw<T>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = WORKER_RPC_TIMEOUT_MS,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const child = this.child;
      if (!child || !child.stdin || child.exitCode !== null || child.killed) {
        reject(
          new ComputerUseError({
            code: "driver_error",
            reason: "Windows computer-use worker is not running.",
          }),
        );
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new ComputerUseError({
            code: "driver_error",
            reason: `Windows computer-use operation "${method}" timed out.`,
          }),
        );
      }, timeoutMs);
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });
      child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }

  async call<T>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs?: number,
  ): Promise<T> {
    await this.ensureWorker();
    return this.callRaw<T>(method, params, timeoutMs);
  }

  async setHotkey(
    shortcut: string | null,
    onTriggered: (reason: string) => void,
  ): Promise<boolean> {
    this.hotkeyShortcut = shortcut;
    this.hotkeyCallback = shortcut === null ? null : onTriggered;
    if (shortcut === null) {
      if (!this.child || this.child.exitCode !== null) return false;
      const result = await this.callRaw<{ readonly registered: boolean }>(
        "registerEmergencyStopHotkey",
        { shortcut: null },
      ).catch(() => ({ registered: false }));
      return result.registered;
    }
    try {
      const result = await this.call<{ readonly registered: boolean }>(
        "registerEmergencyStopHotkey",
        { shortcut },
      );
      return result.registered;
    } catch {
      return false;
    }
  }

  async abort(): Promise<void> {
    if (!this.child || this.child.exitCode !== null) return;
    await this.callRaw("abort", {}).catch(() => {});
  }

  async releaseAllInput(): Promise<void> {
    if (!this.child || this.child.exitCode !== null) return;
    await this.callRaw("releaseAllInput", {}).catch(() => {});
  }

  dispose(): void {
    this.disposed = true;
    const child = this.child;
    this.child = null;
    this.readyPromise = null;
    this.rejectAllPending(
      new ComputerUseError({
        code: "emergency_stopped",
        reason: "Windows computer-use worker shut down.",
      }),
    );
    if (child && child.exitCode === null) {
      try {
        child.stdin?.end();
      } catch {
        // ignore
      }
      setTimeout(() => {
        if (child.exitCode === null) {
          try {
            child.kill();
          } catch {
            // ignore
          }
        }
      }, 250).unref();
    }
  }
}

function resolveKoffiPath(): string | null {
  try {
    return requireForKoffi.resolve("koffi");
  } catch {
    return null;
  }
}

const isComputerUseError = Schema.is(ComputerUseError);

const callWorker = <T>(
  client: WindowsWorkerClient,
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs?: number,
): Effect.Effect<T, ComputerUseError> =>
  Effect.tryPromise({
    try: () => client.call<T>(method, params, timeoutMs),
    catch: (cause) =>
      isComputerUseError(cause)
        ? cause
        : new ComputerUseError({
            code: "driver_error",
            reason: `Windows computer-use call "${method}" failed.`,
          }),
  });

const makeWindowsDriver = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  if (platform !== "win32") {
    return makeUnsupportedDriver(platform);
  }
  const koffiPath = resolveKoffiPath();
  if (koffiPath === null) {
    return makeUnsupportedDriver("win32 (koffi native module not found)");
  }
  const client = new WindowsWorkerClient(koffiPath);
  yield* Effect.addFinalizer(() => Effect.sync(() => client.dispose()));

  // Untraced: each operation runs inside a traced ComputerUseService span.
  return ComputerUseDriver.of({
    supported: true,
    unsupportedReason: null,
    listDisplays: Effect.fnUntraced(function* () {
      return yield* callWorker<ReadonlyArray<ComputerUseDisplay>>(client, "listDisplays");
    }),
    captureRegion: Effect.fnUntraced(function* (input) {
      const result = yield* callWorker<{
        readonly pngBase64: string;
        readonly captureBounds: typeof input.bounds;
        readonly imageWidth: number;
        readonly imageHeight: number;
      }>(client, "captureRegion", input);
      return {
        png: new Uint8Array(Buffer.from(result.pngBase64, "base64")),
        captureBounds: result.captureBounds,
        imageWidth: result.imageWidth,
        imageHeight: result.imageHeight,
      };
    }),
    mouseMove: Effect.fnUntraced(function* (input) {
      yield* callWorker(client, "mouseMove", input);
    }),
    mouseClick: Effect.fnUntraced(function* (input) {
      yield* callWorker(client, "mouseClick", input);
    }),
    mouseDrag: Effect.fnUntraced(function* (input) {
      yield* callWorker(client, "mouseDrag", input);
    }),
    mouseScroll: Effect.fnUntraced(function* (input) {
      yield* callWorker(client, "mouseScroll", input);
    }),
    typeText: Effect.fnUntraced(function* (input) {
      // Typing is paced per character, so long text needs more than the default deadline.
      const perCharacterMs = Math.max(input.delayMs, 10) + 20;
      const timeoutMs = WORKER_RPC_TIMEOUT_MS + input.text.length * perCharacterMs;
      return yield* callWorker<{ readonly pasted: boolean }>(client, "typeText", input, timeoutMs);
    }),
    pressKeys: Effect.fnUntraced(function* (input) {
      yield* callWorker(client, "pressKeys", input);
    }),
    listWindows: Effect.fnUntraced(function* (input) {
      return yield* callWorker<ReadonlyArray<ComputerUseWindow>>(client, "listWindows", input);
    }),
    focusWindow: Effect.fnUntraced(function* (input) {
      return yield* callWorker<ComputerUseWindow>(client, "focusWindow", { ...input });
    }),
    openApp: Effect.fnUntraced(function* (input) {
      return yield* callWorker<{ readonly processId: number }>(client, "openApp", input);
    }),
    getWindowAtPoint: Effect.fnUntraced(function* (input) {
      return yield* callWorker<ComputerUseWindow | null>(client, "getWindowAtPoint", input);
    }),
    getForegroundWindow: Effect.fnUntraced(function* () {
      return yield* callWorker<ComputerUseWindow | null>(client, "getForegroundWindow");
    }),
    releaseAllInput: Effect.fnUntraced(function* () {
      yield* Effect.promise(() => client.releaseAllInput());
    }),
    abortActiveAction: Effect.fnUntraced(function* () {
      yield* Effect.promise(() => client.abort());
    }),
    registerEmergencyStopHotkey: Effect.fnUntraced(function* ({ shortcut, onTriggered }) {
      return yield* Effect.promise(() => client.setHotkey(shortcut, onTriggered));
    }),
  });
});

export const layer = Layer.effect(ComputerUseDriver, makeWindowsDriver);
