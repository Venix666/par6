import {
  COMPUTER_USE_UNTRUSTED_SCREEN_NOTICE,
  type ComputerUseActionResult,
  type ComputerUseActiveController,
  type ComputerUseApprovalKind,
  type ComputerUseApprovalRequest,
  type ComputerUseClickInput,
  type ComputerUseDragInput,
  ComputerUseError,
  type ComputerUseFocusWindowInput,
  type ComputerUseListDisplaysInput,
  type ComputerUseListDisplaysResult,
  type ComputerUseListWindowsInput,
  type ComputerUseListWindowsResult,
  type ComputerUseMouseMoveInput,
  type ComputerUseOpenAppInput,
  type ComputerUsePressKeysInput,
  type ComputerUseScreenshotInput,
  type ComputerUseScreenshotResult,
  type ComputerUseScrollInput,
  type ComputerUseState,
  type ComputerUseTypeTextInput,
  type ComputerUseWaitInput,
  type ComputerUseWindow,
  DEFAULT_COMPUTER_USE_EMERGENCY_STOP_SHORTCUT,
  IsoDateTime,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../serverSettings.ts";
import { ComputerUseDriver } from "./ComputerUseDriver.ts";
import {
  computeCaptureTransform,
  computeVirtualScreenBounds,
  DEFAULT_MAX_SCREENSHOT_DIMENSION,
  resolveCaptureBounds,
  resolveInputPoint,
  type ScreenshotTransform,
} from "./CoordinateMapper.ts";

declare const __PAR6_BUILD__: string | undefined;
const BUILD = typeof __PAR6_BUILD__ === "string" && __PAR6_BUILD__ ? __PAR6_BUILD__ : "dev";

const DEFAULT_APPROVAL_TIMEOUT = Duration.seconds(120);

const SENSITIVE_TITLE_PATTERNS: ReadonlyArray<{
  readonly category: string;
  readonly pattern: RegExp;
}> = [
  {
    category: "purchase or payment",
    pattern:
      /\b(checkout|payment|billing|purchase|place order|buy now|confirm order|pay now|credit card|bank|paypal|venmo|stripe)\b/i,
  },
  {
    category: "password or authentication",
    pattern:
      /\b(password|passphrase|sign in|log in|login|authenticate|two-factor|2fa|credential|vault|keychain)\b/i,
  },
  {
    category: "file deletion or system removal",
    pattern: /\b(delete|recycle bin|remove permanently|format drive|uninstall)\b/i,
  },
];

const MESSAGING_EXECUTABLES: ReadonlySet<string> = new Set([
  "outlook.exe",
  "olk.exe",
  "thunderbird.exe",
  "slack.exe",
  "discord.exe",
  "teams.exe",
  "ms-teams.exe",
  "telegram.exe",
  "whatsapp.exe",
  "signal.exe",
  "hxmail.exe",
]);

const TERMINAL_EXECUTABLES: ReadonlySet<string> = new Set([
  "alacritty.exe",
  "bash.exe",
  "cmd.exe",
  "conhost.exe",
  "mintty.exe",
  "openconsole.exe",
  "powershell.exe",
  "pwsh.exe",
  "wezterm-gui.exe",
  "windowsterminal.exe",
  "wsl.exe",
  "wt.exe",
]);

/** Programs whose job is to run other code. */
const SCRIPT_HOST_EXECUTABLES: ReadonlySet<string> = new Set([
  "cscript.exe",
  "forfiles.exe",
  "installutil.exe",
  "msbuild.exe",
  "mshta.exe",
  "msiexec.exe",
  "node.exe",
  "python.exe",
  "pythonw.exe",
  "reg.exe",
  "regedit.exe",
  "regsvr32.exe",
  "runas.exe",
  "rundll32.exe",
  "schtasks.exe",
  "wmic.exe",
  "wscript.exe",
]);

const BROWSER_EXECUTABLES: ReadonlySet<string> = new Set([
  "arc.exe",
  "brave.exe",
  "chrome.exe",
  "firefox.exe",
  "msedge.exe",
  "opera.exe",
  "vivaldi.exe",
  "zen.exe",
]);

// Browsers only expose the tab title, so this cannot catch every mail or chat page.
const WEB_MESSAGING_TITLE =
  /\b(gmail|outlook|proton ?mail|yahoo mail|zoho mail|fastmail|icloud mail|roundcube|whatsapp|slack|discord|messenger|telegram|microsoft teams)\b/i;

/** Why launching this needs a one-off confirmation, or undefined when it does not. */
function riskyLaunchReason(app: string, args: ReadonlyArray<string>): string | undefined {
  const exe = normalizeAppExecutable(app);
  const runsCode =
    !exe.endsWith(".exe") || TERMINAL_EXECUTABLES.has(exe) || SCRIPT_HOST_EXECUTABLES.has(exe);
  if (!runsCode && args.length === 0) return undefined;
  const command = [app, ...args.map((arg) => JSON.stringify(arg))].join(" ");
  return `Launch ${command}. This can run commands on your computer.`;
}

// Keys that move to another window on purpose, after which the old target no longer applies.
function switchesWindow(keys: ReadonlyArray<string>): boolean {
  const names = keys.map((key) => key.trim().toLowerCase());
  return (
    names.some((name) =>
      ["win", "meta", "super", "cmd", "command", "lwin", "rwin"].includes(name),
    ) ||
    (names.includes("tab") && names.some((name) => ["alt", "lalt", "ralt"].includes(name)))
  );
}

const PASSWORD_MANAGER_EXECUTABLES: ReadonlySet<string> = new Set([
  "1password.exe",
  "bitwarden.exe",
  "keepass.exe",
  "keepassxc.exe",
  "lastpass.exe",
  "dashlane.exe",
]);

export interface ComputerUseCaller {
  readonly threadId: ThreadId;
  readonly threadTitle: string;
  readonly computerUseEnabled: boolean;
  readonly isSubagent: boolean;
}

export interface ComputerUseServiceConfig {
  readonly approvalTimeout?: Duration.Duration;
}

interface PendingApprovalEntry {
  readonly request: ComputerUseApprovalRequest;
  readonly deferred: Deferred.Deferred<boolean>;
}

interface InternalState {
  readonly activeController: ComputerUseActiveController | null;
  readonly approvedThreads: ReadonlySet<ThreadId>;
  /** Threads the user allowed to use any app without further app prompts. */
  readonly allAppsThreads: ReadonlySet<ThreadId>;
  readonly approvedAppsByThread: ReadonlyMap<ThreadId, ReadonlySet<string>>;
  readonly lastTransformByThread: ReadonlyMap<ThreadId, ScreenshotTransform>;
  /** Executable each thread last opened, focused or clicked; keyboard input must go there. */
  readonly targetAppByThread: ReadonlyMap<ThreadId, string>;
  readonly pendingApprovals: ReadonlyMap<string, PendingApprovalEntry>;
  readonly hotkeyUnavailable: boolean;
  readonly lastEmergencyStopAt: IsoDateTime | null;
  readonly lastEmergencyStopReason: string | null;
  readonly stopEpoch: number;
  readonly nextApprovalSeq: number;
}

const INITIAL_STATE: InternalState = {
  activeController: null,
  approvedThreads: new Set(),
  allAppsThreads: new Set(),
  approvedAppsByThread: new Map(),
  lastTransformByThread: new Map(),
  targetAppByThread: new Map(),
  pendingApprovals: new Map(),
  hotkeyUnavailable: false,
  lastEmergencyStopAt: null,
  lastEmergencyStopReason: null,
  stopEpoch: 0,
  nextApprovalSeq: 1,
};

function normalizeAppExecutable(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const slashIdx = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  const base = (slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed).toLowerCase();
  return base.includes(".") ? base : `${base}.exe`;
}

function detectSensitiveActionReason(input: {
  readonly toolName: string;
  readonly explicitReason?: string | undefined;
  readonly window?: ComputerUseWindow | null | undefined;
  readonly keys?: ReadonlyArray<string> | undefined;
  readonly text?: string | undefined;
}): string | null {
  if (input.explicitReason && input.explicitReason.trim().length > 0) {
    return input.explicitReason.trim();
  }
  if (input.keys && input.keys.length > 0) {
    const normalized = input.keys.map((key) => key.trim().toLowerCase());
    if (normalized.includes("delete") || normalized.includes("del")) {
      return `Pressing ${input.keys.join("+")} may delete files or data.`;
    }
  }
  const win = input.window;
  if (!win) return null;
  const exe = win.executableName.toLowerCase();
  // The Windows Run box belongs to Explorer and executes what is typed into it.
  if (TERMINAL_EXECUTABLES.has(exe) || (exe === "explorer.exe" && win.title === "Run")) {
    const entersKey = input.keys?.some((key) => /^(enter|return)$/i.test(key.trim()));
    if (entersKey) return `Pressing Enter in ${win.executableName} runs what is typed there.`;
    if (input.text !== undefined && /[\r\n]/.test(input.text)) {
      return `Typing into ${win.executableName} will run: ${input.text}`;
    }
  }
  if (PASSWORD_MANAGER_EXECUTABLES.has(exe)) {
    return `Interacting with password manager (${win.executableName}).`;
  }
  const isMessaging =
    MESSAGING_EXECUTABLES.has(exe) ||
    (BROWSER_EXECUTABLES.has(exe) && WEB_MESSAGING_TITLE.test(win.title));
  if (
    isMessaging &&
    (input.toolName === "computer_click" ||
      input.toolName === "computer_type_text" ||
      input.toolName === "computer_press_keys")
  ) {
    return `Interacting with messaging/email app (${win.executableName}) may send a message.`;
  }
  const title = win.title;
  if (title) {
    for (const candidate of SENSITIVE_TITLE_PATTERNS) {
      if (candidate.pattern.test(title)) {
        return `Target window "${title}" appears to involve ${candidate.category}.`;
      }
    }
  }
  return null;
}

export class ComputerUseService extends Context.Service<
  ComputerUseService,
  {
    readonly getState: Effect.Effect<ComputerUseState>;
    readonly subscribeState: Effect.Effect<
      Stream.Stream<ComputerUseState>,
      never,
      import("effect/Scope").Scope
    >;
    readonly emergencyStop: (reason?: string) => Effect.Effect<ComputerUseState>;
    readonly respondApproval: (input: {
      readonly requestId: string;
      readonly approved: boolean;
      readonly allowThread?: boolean | undefined;
    }) => Effect.Effect<ComputerUseState, ComputerUseError>;
    readonly releaseControl: (threadId?: ThreadId) => Effect.Effect<ComputerUseState>;
    readonly clearThreadState: (threadId: ThreadId) => Effect.Effect<void>;
    readonly listDisplays: (
      caller: ComputerUseCaller,
      input: ComputerUseListDisplaysInput,
    ) => Effect.Effect<ComputerUseListDisplaysResult, ComputerUseError>;
    readonly screenshot: (
      caller: ComputerUseCaller,
      input: ComputerUseScreenshotInput,
    ) => Effect.Effect<ComputerUseScreenshotResult, ComputerUseError>;
    readonly mouseMove: (
      caller: ComputerUseCaller,
      input: ComputerUseMouseMoveInput,
    ) => Effect.Effect<ComputerUseActionResult, ComputerUseError>;
    readonly click: (
      caller: ComputerUseCaller,
      input: ComputerUseClickInput,
    ) => Effect.Effect<ComputerUseActionResult, ComputerUseError>;
    readonly drag: (
      caller: ComputerUseCaller,
      input: ComputerUseDragInput,
    ) => Effect.Effect<ComputerUseActionResult, ComputerUseError>;
    readonly scroll: (
      caller: ComputerUseCaller,
      input: ComputerUseScrollInput,
    ) => Effect.Effect<ComputerUseActionResult, ComputerUseError>;
    readonly typeText: (
      caller: ComputerUseCaller,
      input: ComputerUseTypeTextInput,
    ) => Effect.Effect<ComputerUseActionResult, ComputerUseError>;
    readonly pressKeys: (
      caller: ComputerUseCaller,
      input: ComputerUsePressKeysInput,
    ) => Effect.Effect<ComputerUseActionResult, ComputerUseError>;
    readonly wait: (
      caller: ComputerUseCaller,
      input: ComputerUseWaitInput,
    ) => Effect.Effect<ComputerUseActionResult, ComputerUseError>;
    readonly listWindows: (
      caller: ComputerUseCaller,
      input: ComputerUseListWindowsInput,
    ) => Effect.Effect<ComputerUseListWindowsResult, ComputerUseError>;
    readonly focusWindow: (
      caller: ComputerUseCaller,
      input: ComputerUseFocusWindowInput,
    ) => Effect.Effect<ComputerUseActionResult, ComputerUseError>;
    readonly openApp: (
      caller: ComputerUseCaller,
      input: ComputerUseOpenAppInput,
    ) => Effect.Effect<ComputerUseActionResult, ComputerUseError>;
  }
>()("t3/computerUse/ComputerUseService") {}

const make = Effect.fn("ComputerUseService.make")(function* (
  config: ComputerUseServiceConfig = {},
) {
  const driver = yield* ComputerUseDriver;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const stateRef = yield* Ref.make<InternalState>(INITIAL_STATE);
  const statePubSub = yield* PubSub.unbounded<ComputerUseState>();
  const stopSignalRef = yield* Ref.make(yield* Deferred.make<string>());
  const approvalTimeout = config.approvalTimeout ?? DEFAULT_APPROVAL_TIMEOUT;

  const nowIso = DateTime.now.pipe(Effect.map((now) => IsoDateTime.make(DateTime.formatIso(now))));

  const readSettingsSnapshot = serverSettings.getSettings.pipe(
    Effect.map((settings) => ({
      enabled: settings.enableComputerUse,
      allowSidekick: settings.allowSidekickComputerUse,
      emergencyStopShortcut:
        settings.computerUseEmergencyStopShortcut || DEFAULT_COMPUTER_USE_EMERGENCY_STOP_SHORTCUT,
    })),
    Effect.orElseSucceed(() => ({
      enabled: false,
      allowSidekick: false,
      emergencyStopShortcut: DEFAULT_COMPUTER_USE_EMERGENCY_STOP_SHORTCUT,
    })),
  );

  const buildPublicState = Effect.fn("ComputerUseService.buildPublicState")(function* () {
    const [settings, internal] = yield* Effect.all([readSettingsSnapshot, Ref.get(stateRef)]);
    return {
      enabled: settings.enabled,
      allowSidekick: settings.allowSidekick,
      emergencyStopShortcut: settings.emergencyStopShortcut,
      supported: driver.supported,
      unsupportedReason: driver.unsupportedReason,
      activeController: internal.activeController && {
        ...internal.activeController,
        allAppsAllowed: internal.allAppsThreads.has(internal.activeController.threadId),
      },
      build: BUILD,
      emergencyStopUnavailable: internal.hotkeyUnavailable,
      pendingApprovals: Array.from(internal.pendingApprovals.values(), (entry) => entry.request),
      lastEmergencyStopAt: internal.lastEmergencyStopAt,
      lastEmergencyStopReason: internal.lastEmergencyStopReason,
    } satisfies ComputerUseState;
  });

  const publishState = Effect.fn("ComputerUseService.publishState")(function* () {
    const next = yield* buildPublicState();
    yield* PubSub.publish(statePubSub, next);
    return next;
  });

  const disarmHotkeyIfIdle = Effect.fn("ComputerUseService.disarmHotkeyIfIdle")(function* () {
    const current = yield* Ref.get(stateRef);
    if (current.activeController === null) {
      yield* driver.registerEmergencyStopHotkey({
        shortcut: null,
        onTriggered: () => {},
      });
      yield* Ref.update(stateRef, (state) => ({ ...state, hotkeyUnavailable: false }));
    }
  });

  const emergencyStop = Effect.fn("ComputerUseService.emergencyStop")(function* (
    reason = "Emergency stop triggered by user.",
  ) {
    const stoppedAt = yield* nowIso;
    const previousSignal = yield* Ref.get(stopSignalRef);
    const nextSignal = yield* Deferred.make<string>();
    yield* Ref.set(stopSignalRef, nextSignal);
    yield* Deferred.succeed(previousSignal, reason).pipe(Effect.ignore);

    const pendingToDeny = yield* Ref.modify(stateRef, (current) => {
      const pending = Array.from(current.pendingApprovals.values());
      const nextState: InternalState = {
        ...current,
        activeController: null,
        approvedThreads: new Set(),
        allAppsThreads: new Set(),
        approvedAppsByThread: new Map(),
        lastTransformByThread: new Map(),
        targetAppByThread: new Map(),
        pendingApprovals: new Map(),
        lastEmergencyStopAt: stoppedAt,
        lastEmergencyStopReason: reason,
        stopEpoch: current.stopEpoch + 1,
      };
      return [pending, nextState] as const;
    });

    for (const entry of pendingToDeny) {
      yield* Deferred.succeed(entry.deferred, false).pipe(Effect.ignore);
    }

    yield* driver.abortActiveAction();
    yield* driver.releaseAllInput();
    yield* disarmHotkeyIfIdle();
    return yield* publishState();
  });

  // Bridge synchronous hotkey callbacks from the Windows worker back into this service.
  const services = yield* Effect.context<never>();
  const onWorkerHotkeyTriggered = (reason: string) => {
    Effect.runForkWith(services)(emergencyStop(reason));
  };

  const armHotkey = Effect.fn("ComputerUseService.armHotkey")(function* () {
    const settings = yield* readSettingsSnapshot;
    if (!settings.emergencyStopShortcut) return;
    const registered = yield* driver.registerEmergencyStopHotkey({
      shortcut: settings.emergencyStopShortcut,
      onTriggered: onWorkerHotkeyTriggered,
    });
    yield* Ref.update(stateRef, (state) => ({ ...state, hotkeyUnavailable: !registered }));
  });

  const setTargetApp = (threadId: ThreadId, executableName: string | null) =>
    Ref.update(stateRef, (state) => {
      const next = new Map(state.targetAppByThread);
      const app = normalizeAppExecutable(executableName ?? "");
      // Explorer owns the taskbar and Start button, which lead to some other window.
      if (app && app !== "explorer.exe") next.set(threadId, app);
      else next.delete(threadId);
      return { ...state, targetAppByThread: next };
    });

  const foregroundOrNull = driver.getForegroundWindow().pipe(Effect.orElseSucceed(() => null));

  // Answering an approval in Par6 brings Par6 to the front. Put back what was there before.
  const restoreForeground = Effect.fn("ComputerUseService.restoreForeground")(function* (
    previous: ComputerUseWindow | null,
  ) {
    if (previous === null || previous.elevated) return;
    const current = yield* foregroundOrNull;
    if (current?.id === previous.id) return;
    // Best effort: keyboard actions check the foreground again before sending anything.
    yield* driver.focusWindow({ windowId: previous.id }).pipe(Effect.ignore);
  });

  const requestHumanApproval = Effect.fn("ComputerUseService.requestHumanApproval")(function* (
    caller: ComputerUseCaller,
    input: {
      readonly kind: ComputerUseApprovalKind;
      readonly toolName: string;
      readonly summary: string;
      readonly appName: string | null;
      readonly windowTitle: string | null;
    },
  ) {
    const previousForeground = yield* foregroundOrNull;
    const deferred = yield* Deferred.make<boolean>();
    const requestedAt = yield* nowIso;
    const requestId = yield* Ref.modify(stateRef, (current) => {
      const id = `cu-approval:${current.nextApprovalSeq}`;
      const request: ComputerUseApprovalRequest = {
        id,
        threadId: caller.threadId,
        threadTitle: caller.threadTitle,
        kind: input.kind,
        toolName: input.toolName,
        summary: input.summary,
        appName: input.appName,
        windowTitle: input.windowTitle,
        requestedAt,
      };
      const nextPending = new Map(current.pendingApprovals);
      nextPending.set(id, { request, deferred });
      return [
        id,
        {
          ...current,
          nextApprovalSeq: current.nextApprovalSeq + 1,
          pendingApprovals: nextPending,
        },
      ] as const;
    });

    yield* publishState();

    const cleanup = Ref.update(stateRef, (current) => {
      if (!current.pendingApprovals.has(requestId)) return current;
      const nextPending = new Map(current.pendingApprovals);
      nextPending.delete(requestId);
      return { ...current, pendingApprovals: nextPending };
    }).pipe(Effect.andThen(publishState()), Effect.asVoid);

    const outcome = yield* Deferred.await(deferred).pipe(
      Effect.timeoutOption(approvalTimeout),
      Effect.ensuring(cleanup),
    );

    if (Option.isNone(outcome)) {
      return yield* new ComputerUseError({
        code: "approval_timeout",
        reason: `Timed out waiting for user approval: ${input.summary}`,
      });
    }
    if (!outcome.value) {
      return yield* new ComputerUseError({
        code: "approval_denied",
        reason: `User denied computer-use approval: ${input.summary}`,
      });
    }
    yield* restoreForeground(previousForeground);
  });

  const assertPermissionsAndAcquireLock = Effect.fn(
    "ComputerUseService.assertPermissionsAndAcquireLock",
  )(function* (caller: ComputerUseCaller, toolName: string) {
    if (!driver.supported) {
      return yield* new ComputerUseError({
        code: "unsupported_platform",
        reason:
          driver.unsupportedReason ?? "Desktop computer use is not supported on this platform.",
      });
    }
    const settings = yield* readSettingsSnapshot;
    if (!settings.enabled) {
      return yield* new ComputerUseError({
        code: "disabled",
        reason:
          "Computer use is off by default. Ask the user to enable it in Settings → Computer Use.",
      });
    }
    if (!caller.computerUseEnabled) {
      return yield* new ComputerUseError({
        code: "thread_disabled",
        reason:
          "Computer use is disabled for this thread. Ask the user to enable the Computer Use toggle in the chat composer.",
      });
    }
    if (caller.isSubagent && !settings.allowSidekick) {
      return yield* new ComputerUseError({
        code: "sidekick_denied",
        reason:
          "Sidekicks and delegated subagents are not permitted to control the desktop unless the user enables 'Allow sidekicks to use computer control' in Settings.",
      });
    }

    const current = yield* Ref.get(stateRef);
    if (
      current.activeController !== null &&
      current.activeController.threadId !== caller.threadId
    ) {
      return yield* new ComputerUseError({
        code: "controller_busy",
        reason: `Another thread ("${current.activeController.threadTitle}") is currently controlling the desktop. Only one agent may control the computer at a time.`,
      });
    }

    if (!current.approvedThreads.has(caller.threadId)) {
      yield* requestHumanApproval(caller, {
        kind: "initial_control",
        toolName,
        summary: `Allow "${caller.threadTitle}" to view and control your desktop?`,
        appName: null,
        windowTitle: null,
      });
    }

    const timestamp = yield* nowIso;
    type AcquireOutcome =
      | { readonly ok: false; readonly holderTitle: string }
      | { readonly ok: true; readonly stopEpoch: number };
    const acquired = yield* Ref.modify(
      stateRef,
      (state): readonly [AcquireOutcome, InternalState] => {
        if (
          state.activeController !== null &&
          state.activeController.threadId !== caller.threadId
        ) {
          return [{ ok: false, holderTitle: state.activeController.threadTitle }, state];
        }
        const nextApprovedThreads = new Set(state.approvedThreads);
        nextApprovedThreads.add(caller.threadId);
        const controller: ComputerUseActiveController = {
          threadId: caller.threadId,
          threadTitle: caller.threadTitle,
          acquiredAt: state.activeController?.acquiredAt ?? timestamp,
          lastActionAt: timestamp,
          currentApp: state.activeController?.currentApp ?? null,
          lastToolName: toolName,
        };
        return [
          { ok: true, stopEpoch: state.stopEpoch },
          {
            ...state,
            activeController: controller,
            approvedThreads: nextApprovedThreads,
          },
        ];
      },
    );

    if (!acquired.ok) {
      return yield* new ComputerUseError({
        code: "controller_busy",
        reason: `Another thread ("${acquired.holderTitle}") is currently controlling the desktop. Only one agent may control the computer at a time.`,
      });
    }

    yield* armHotkey();
    yield* publishState();
    return acquired.stopEpoch;
  });

  const ensureAppApproved = Effect.fn("ComputerUseService.ensureAppApproved")(function* (
    caller: ComputerUseCaller,
    input: {
      readonly toolName: string;
      readonly appName: string;
      readonly windowTitle: string | null;
    },
  ) {
    const normalized = normalizeAppExecutable(input.appName);
    if (!normalized) return;
    const current = yield* Ref.get(stateRef);
    const threadApps = current.approvedAppsByThread.get(caller.threadId);
    if (current.allAppsThreads.has(caller.threadId) || threadApps?.has(normalized)) {
      yield* Ref.update(stateRef, (state) =>
        state.activeController?.threadId === caller.threadId
          ? {
              ...state,
              activeController: { ...state.activeController, currentApp: normalized },
            }
          : state,
      );
      return;
    }

    yield* requestHumanApproval(caller, {
      kind: "new_app",
      toolName: input.toolName,
      summary: input.windowTitle
        ? `Allow "${caller.threadTitle}" to control ${normalized} ("${input.windowTitle}")?`
        : `Allow "${caller.threadTitle}" to open or control ${normalized}?`,
      appName: normalized,
      windowTitle: input.windowTitle,
    });

    yield* Ref.update(stateRef, (state) => {
      const nextMap = new Map(state.approvedAppsByThread);
      const existing = new Set(nextMap.get(caller.threadId) ?? []);
      existing.add(normalized);
      nextMap.set(caller.threadId, existing);
      return {
        ...state,
        approvedAppsByThread: nextMap,
        activeController:
          state.activeController?.threadId === caller.threadId
            ? { ...state.activeController, currentApp: normalized }
            : state.activeController,
      };
    });
    yield* publishState();
  });

  const ensureSensitiveConfirmed = Effect.fn("ComputerUseService.ensureSensitiveConfirmed")(
    function* (
      caller: ComputerUseCaller,
      input: {
        readonly toolName: string;
        readonly explicitReason?: string | undefined;
        readonly window?: ComputerUseWindow | null | undefined;
        readonly keys?: ReadonlyArray<string> | undefined;
        readonly text?: string | undefined;
      },
    ) {
      const reason = detectSensitiveActionReason(input);
      if (reason === null) return;
      yield* requestHumanApproval(caller, {
        kind: "sensitive_action",
        toolName: input.toolName,
        summary: `Confirm sensitive action in "${caller.threadTitle}": ${reason}`,
        appName: input.window?.executableName || null,
        windowTitle: input.window?.title || null,
      });
    },
  );

  const assertNotEmergencyStopped = (expectedEpoch: number) =>
    Ref.get(stateRef).pipe(
      Effect.flatMap((state) =>
        state.stopEpoch !== expectedEpoch
          ? Effect.fail(
              new ComputerUseError({
                code: "emergency_stopped",
                reason: state.lastEmergencyStopReason ?? "Computer use was stopped.",
              }),
            )
          : Effect.void,
      ),
    );

  const withInputSafety = <A>(
    expectedEpoch: number,
    effect: Effect.Effect<A, ComputerUseError>,
  ): Effect.Effect<A, ComputerUseError> =>
    assertNotEmergencyStopped(expectedEpoch).pipe(
      Effect.andThen(effect),
      Effect.onError(() => driver.releaseAllInput()),
    );

  const resolveTargetPoint = Effect.fn("ComputerUseService.resolveTargetPoint")(function* (
    threadId: ThreadId,
    point: { readonly x: number; readonly y: number },
    coordinateSpace: "screenshot" | "screen" = "screenshot",
  ) {
    const [displays, state] = yield* Effect.all([driver.listDisplays(), Ref.get(stateRef)]);
    const virtualBounds = computeVirtualScreenBounds(displays);
    const lastTransform = state.lastTransformByThread.get(threadId) ?? null;
    return resolveInputPoint({
      point,
      coordinateSpace,
      lastTransform,
      virtualScreenBounds: virtualBounds,
    });
  });

  const inspectAndAuthorizePoint = Effect.fn("ComputerUseService.inspectAndAuthorizePoint")(
    function* (
      caller: ComputerUseCaller,
      toolName: string,
      point: { readonly x: number; readonly y: number },
      explicitConfirmation?: string,
    ) {
      const win = yield* driver.getWindowAtPoint(point);
      if (win?.elevated) {
        return yield* new ComputerUseError({
          code: "elevated_window",
          reason: `Cannot control elevated (Administrator / UAC) window "${win.title || win.executableName}". Par3 does not bypass UAC.`,
        });
      }
      if (win?.executableName) {
        yield* ensureAppApproved(caller, {
          toolName,
          appName: win.executableName,
          windowTitle: win.title || null,
        });
      }
      yield* ensureSensitiveConfirmed(caller, {
        toolName,
        explicitReason: explicitConfirmation,
        window: win,
      });
      return win;
    },
  );

  const inspectAndAuthorizeForeground = Effect.fn(
    "ComputerUseService.inspectAndAuthorizeForeground",
  )(function* (
    caller: ComputerUseCaller,
    toolName: string,
    options?: {
      readonly explicitConfirmation?: string | undefined;
      readonly keys?: ReadonlyArray<string> | undefined;
      readonly text?: string | undefined;
    },
  ) {
    const win = yield* driver.getForegroundWindow();
    const targetApp = (yield* Ref.get(stateRef)).targetAppByThread.get(caller.threadId);
    if (targetApp && normalizeAppExecutable(win?.executableName ?? "") !== targetApp) {
      return yield* new ComputerUseError({
        code: "window_not_focused",
        reason: `Nothing was sent: "${win?.title || win?.executableName || "no window"}" is in front, not ${targetApp}. Call computer_focus_window on the window you meant.`,
      });
    }
    if (win?.elevated) {
      return yield* new ComputerUseError({
        code: "elevated_window",
        reason: `Cannot send keyboard input to elevated (Administrator / UAC) window "${win.title || win.executableName}". Par3 does not bypass UAC.`,
      });
    }
    if (win?.executableName) {
      yield* ensureAppApproved(caller, {
        toolName,
        appName: win.executableName,
        windowTitle: win.title || null,
      });
    }
    yield* ensureSensitiveConfirmed(caller, {
      toolName,
      explicitReason: options?.explicitConfirmation,
      window: win,
      keys: options?.keys,
      text: options?.text,
    });
    return win;
  });

  const releaseControl = Effect.fn("ComputerUseService.releaseControl")(function* (
    threadId?: ThreadId,
  ) {
    const { released, denied } = yield* Ref.modify(stateRef, (state) => {
      const releases =
        state.activeController !== null &&
        (threadId === undefined || state.activeController.threadId === threadId);
      // A prompt left behind by a finished run must not hand control back to it.
      const pending = new Map(state.pendingApprovals);
      const cancelled: Array<PendingApprovalEntry> = [];
      for (const [id, entry] of pending) {
        if (threadId === undefined || entry.request.threadId === threadId) {
          pending.delete(id);
          cancelled.push(entry);
        }
      }
      return [
        { released: releases, denied: cancelled },
        {
          ...state,
          activeController: releases ? null : state.activeController,
          pendingApprovals: pending,
        },
      ] as const;
    });
    for (const entry of denied) {
      yield* Deferred.succeed(entry.deferred, false).pipe(Effect.ignore);
    }
    if (released) {
      yield* driver.releaseAllInput();
      yield* disarmHotkeyIfIdle();
    }
    return yield* publishState();
  });

  const clearThreadState = Effect.fn("ComputerUseService.clearThreadState")(function* (
    threadId: ThreadId,
  ) {
    const { released, denied } = yield* Ref.modify(stateRef, (state) => {
      const releasedController = state.activeController?.threadId === threadId;
      const nextApprovedThreads = new Set(state.approvedThreads);
      nextApprovedThreads.delete(threadId);
      const nextAllApps = new Set(state.allAppsThreads);
      nextAllApps.delete(threadId);
      const nextApps = new Map(state.approvedAppsByThread);
      nextApps.delete(threadId);
      const nextTransforms = new Map(state.lastTransformByThread);
      nextTransforms.delete(threadId);
      const nextTargets = new Map(state.targetAppByThread);
      nextTargets.delete(threadId);
      const nextPending = new Map(state.pendingApprovals);
      const cancelledEntries: Array<PendingApprovalEntry> = [];
      for (const [id, entry] of state.pendingApprovals) {
        if (entry.request.threadId === threadId) {
          nextPending.delete(id);
          cancelledEntries.push(entry);
        }
      }
      return [
        { released: releasedController, denied: cancelledEntries },
        {
          ...state,
          activeController: releasedController ? null : state.activeController,
          approvedThreads: nextApprovedThreads,
          allAppsThreads: nextAllApps,
          approvedAppsByThread: nextApps,
          lastTransformByThread: nextTransforms,
          targetAppByThread: nextTargets,
          pendingApprovals: nextPending,
        },
      ] as const;
    });
    for (const entry of denied) {
      yield* Deferred.succeed(entry.deferred, false).pipe(Effect.ignore);
    }
    if (released) {
      yield* driver.releaseAllInput();
      yield* disarmHotkeyIfIdle();
    }
    yield* publishState();
  });

  const respondApproval = Effect.fn("ComputerUseService.respondApproval")(function* (input: {
    readonly requestId: string;
    readonly approved: boolean;
    readonly allowThread?: boolean | undefined;
  }) {
    const entry = yield* Ref.modify(stateRef, (state) => {
      const found = state.pendingApprovals.get(input.requestId);
      if (!found) return [undefined, state] as const;
      const nextPending = new Map(state.pendingApprovals);
      nextPending.delete(input.requestId);
      // Sensitive actions are confirmed one by one, whatever was allowed before.
      const allowThread =
        input.approved && input.allowThread && found.request.kind !== "sensitive_action";
      return [
        found,
        {
          ...state,
          pendingApprovals: nextPending,
          allAppsThreads: allowThread
            ? new Set(state.allAppsThreads).add(found.request.threadId)
            : state.allAppsThreads,
        },
      ] as const;
    });
    if (!entry) {
      return yield* new ComputerUseError({
        code: "invalid_input",
        reason: `Approval request "${input.requestId}" is no longer pending.`,
      });
    }
    yield* Deferred.succeed(entry.deferred, input.approved).pipe(Effect.ignore);
    return yield* publishState();
  });

  // Release control immediately if the user turns off Computer Use in settings.
  const settingsChanges = yield* serverSettings.subscribeChanges;
  yield* Stream.runForEach(settingsChanges, (nextSettings) =>
    Effect.gen(function* () {
      if (!nextSettings.enableComputerUse) {
        const current = yield* Ref.get(stateRef);
        // Also ends grants left over from a released thread.
        if (
          current.activeController !== null ||
          current.pendingApprovals.size > 0 ||
          current.approvedThreads.size > 0
        ) {
          yield* emergencyStop("Computer use was turned off in Settings.");
        } else {
          yield* publishState();
        }
        return;
      }
      const current = yield* Ref.get(stateRef);
      if (current.activeController !== null) {
        yield* armHotkey();
      }
      yield* publishState();
    }),
  ).pipe(Effect.forkScoped);

  return ComputerUseService.of({
    getState: buildPublicState(),
    subscribeState: Effect.gen(function* () {
      const initial = yield* buildPublicState();
      const updates = Stream.fromPubSub(statePubSub);
      return Stream.concat(Stream.make(initial), updates);
    }),
    emergencyStop,
    respondApproval,
    releaseControl,
    clearThreadState,

    listDisplays: Effect.fn("ComputerUseService.listDisplays")(function* (caller, _input) {
      const epoch = yield* assertPermissionsAndAcquireLock(caller, "computer_list_displays");
      yield* assertNotEmergencyStopped(epoch);
      const displays = yield* driver.listDisplays();
      return {
        displays,
        virtualScreenBounds: computeVirtualScreenBounds(displays),
      };
    }),

    screenshot: Effect.fn("ComputerUseService.screenshot")(function* (caller, input) {
      const epoch = yield* assertPermissionsAndAcquireLock(caller, "computer_screenshot");
      yield* assertNotEmergencyStopped(epoch);
      const displays = yield* driver.listDisplays();
      const resolved = resolveCaptureBounds({
        displays,
        displayId: input.displayId,
        region: input.region,
      });
      if (resolved === null) {
        return yield* new ComputerUseError({
          code: "invalid_input",
          reason: input.displayId
            ? `Display "${input.displayId}" was not found. Call computer_list_displays first.`
            : "Requested screenshot region lies outside the virtual desktop.",
        });
      }
      const transform = computeCaptureTransform({
        captureBounds: resolved.captureBounds,
        maxDimension: input.maxDimension ?? DEFAULT_MAX_SCREENSHOT_DIMENSION,
        displays,
        displayId: resolved.displayId,
      });
      const captured = yield* driver.captureRegion({
        bounds: transform.captureBounds,
        targetWidth: transform.imageWidth,
        targetHeight: transform.imageHeight,
      });
      yield* assertNotEmergencyStopped(epoch);
      yield* Ref.update(stateRef, (state) => {
        const next = new Map(state.lastTransformByThread);
        next.set(caller.threadId, transform);
        return { ...state, lastTransformByThread: next };
      });
      return {
        screenshot: {
          mimeType: "image/png" as const,
          data: Buffer.from(captured.png).toString("base64"),
          width: captured.imageWidth,
          height: captured.imageHeight,
        },
        captureBounds: transform.captureBounds,
        scaleFactor: transform.scaleFactor,
        scaleX: transform.scaleX,
        scaleY: transform.scaleY,
        dpiScale: transform.dpiScale,
        displayId: transform.displayId,
        untrustedContentWarning: COMPUTER_USE_UNTRUSTED_SCREEN_NOTICE,
      };
    }),

    mouseMove: Effect.fn("ComputerUseService.mouseMove")(function* (caller, input) {
      const epoch = yield* assertPermissionsAndAcquireLock(caller, "computer_mouse_move");
      const point = yield* resolveTargetPoint(
        caller.threadId,
        { x: input.x, y: input.y },
        input.coordinateSpace ?? "screenshot",
      );
      yield* inspectAndAuthorizePoint(caller, "computer_mouse_move", point);
      yield* withInputSafety(epoch, driver.mouseMove(point));
      return { ok: true, screenX: point.x, screenY: point.y };
    }),

    click: Effect.fn("ComputerUseService.click")(function* (caller, input) {
      const epoch = yield* assertPermissionsAndAcquireLock(caller, "computer_click");
      const point = yield* resolveTargetPoint(
        caller.threadId,
        { x: input.x, y: input.y },
        input.coordinateSpace ?? "screenshot",
      );
      const win = yield* inspectAndAuthorizePoint(
        caller,
        "computer_click",
        point,
        input.requiresConfirmation,
      );
      yield* withInputSafety(
        epoch,
        driver.mouseClick({
          x: point.x,
          y: point.y,
          button: input.button ?? "left",
          doubleClick: input.doubleClick ?? false,
        }),
      );
      yield* setTargetApp(caller.threadId, win?.executableName ?? null);
      return { ok: true, screenX: point.x, screenY: point.y };
    }),

    drag: Effect.fn("ComputerUseService.drag")(function* (caller, input) {
      const epoch = yield* assertPermissionsAndAcquireLock(caller, "computer_drag");
      const space = input.coordinateSpace ?? "screenshot";
      const from = yield* resolveTargetPoint(
        caller.threadId,
        { x: input.fromX, y: input.fromY },
        space,
      );
      const to = yield* resolveTargetPoint(caller.threadId, { x: input.toX, y: input.toY }, space);
      yield* inspectAndAuthorizePoint(caller, "computer_drag", from, input.requiresConfirmation);
      const dropWindow = yield* inspectAndAuthorizePoint(caller, "computer_drag", to);
      yield* withInputSafety(
        epoch,
        driver.mouseDrag({
          fromX: from.x,
          fromY: from.y,
          toX: to.x,
          toY: to.y,
          button: input.button ?? "left",
          steps: input.steps ?? 12,
        }),
      );
      yield* setTargetApp(caller.threadId, dropWindow?.executableName ?? null);
      return { ok: true, screenX: to.x, screenY: to.y };
    }),

    scroll: Effect.fn("ComputerUseService.scroll")(function* (caller, input) {
      const epoch = yield* assertPermissionsAndAcquireLock(caller, "computer_scroll");
      const point = yield* resolveTargetPoint(
        caller.threadId,
        { x: input.x, y: input.y },
        input.coordinateSpace ?? "screenshot",
      );
      yield* inspectAndAuthorizePoint(caller, "computer_scroll", point);
      yield* withInputSafety(
        epoch,
        driver.mouseScroll({
          x: point.x,
          y: point.y,
          deltaX: input.deltaX ?? 0,
          deltaY: input.deltaY ?? 0,
        }),
      );
      return { ok: true, screenX: point.x, screenY: point.y };
    }),

    typeText: Effect.fn("ComputerUseService.typeText")(function* (caller, input) {
      const epoch = yield* assertPermissionsAndAcquireLock(caller, "computer_type_text");
      const win = yield* inspectAndAuthorizeForeground(caller, "computer_type_text", {
        explicitConfirmation: input.requiresConfirmation,
        text: input.text,
      });
      const { pasted } = yield* withInputSafety(
        epoch,
        driver.typeText({
          text: input.text,
          delayMs: input.delayMs ?? 0,
          expectedProcessId: win?.processId,
        }),
      );
      const method = pasted ? "clipboard paste" : "key events";
      return {
        ok: true,
        detail: `Typed ${input.text.length} character(s) by ${method} (build ${BUILD}).`,
      };
    }),

    pressKeys: Effect.fn("ComputerUseService.pressKeys")(function* (caller, input) {
      const epoch = yield* assertPermissionsAndAcquireLock(caller, "computer_press_keys");
      const win = yield* inspectAndAuthorizeForeground(caller, "computer_press_keys", {
        explicitConfirmation: input.requiresConfirmation,
        keys: input.keys,
      });
      yield* withInputSafety(
        epoch,
        driver.pressKeys({
          keys: input.keys,
          holdMs: input.holdMs ?? 25,
          expectedProcessId: win?.processId,
        }),
      );
      if (switchesWindow(input.keys)) yield* setTargetApp(caller.threadId, null);
      return { ok: true, detail: `Pressed ${input.keys.join("+")}.` };
    }),

    wait: Effect.fn("ComputerUseService.wait")(function* (caller, input) {
      const epoch = yield* assertPermissionsAndAcquireLock(caller, "computer_wait");
      const stopSignal = yield* Ref.get(stopSignalRef);
      yield* assertNotEmergencyStopped(epoch);
      const result = yield* Effect.raceFirst(
        Effect.sleep(Duration.millis(input.ms)).pipe(Effect.as({ stopped: false as const })),
        Deferred.await(stopSignal).pipe(
          Effect.map((reason) => ({ stopped: true as const, reason })),
        ),
      );
      if (result.stopped) {
        return yield* new ComputerUseError({
          code: "emergency_stopped",
          reason: result.reason,
        });
      }
      yield* assertNotEmergencyStopped(epoch);
      return { ok: true, detail: `Waited ${input.ms} ms.` };
    }),

    listWindows: Effect.fn("ComputerUseService.listWindows")(function* (caller, input) {
      const epoch = yield* assertPermissionsAndAcquireLock(caller, "computer_list_windows");
      yield* assertNotEmergencyStopped(epoch);
      const windows = yield* driver.listWindows({
        includeMinimized: input.includeMinimized ?? false,
      });
      return {
        windows,
        untrustedContentWarning: COMPUTER_USE_UNTRUSTED_SCREEN_NOTICE,
      };
    }),

    focusWindow: Effect.fn("ComputerUseService.focusWindow")(function* (caller, input) {
      const epoch = yield* assertPermissionsAndAcquireLock(caller, "computer_focus_window");
      if (!input.windowId && !input.titleContains && !input.executableName) {
        return yield* new ComputerUseError({
          code: "invalid_input",
          reason: "Provide windowId, titleContains, or executableName.",
        });
      }
      const allWindows = yield* driver.listWindows({ includeMinimized: true });
      const target = allWindows.find((win) => {
        if (input.windowId && win.id === input.windowId) return true;
        if (
          input.titleContains &&
          win.title.toLowerCase().includes(input.titleContains.toLowerCase())
        ) {
          return true;
        }
        if (
          input.executableName &&
          win.executableName.toLowerCase() === input.executableName.toLowerCase()
        ) {
          return true;
        }
        return false;
      });
      if (!target) {
        return yield* new ComputerUseError({
          code: "invalid_input",
          reason: "No matching window found.",
        });
      }
      if (target.elevated) {
        return yield* new ComputerUseError({
          code: "elevated_window",
          reason: `Cannot focus elevated (Administrator / UAC) window "${target.title || target.executableName}". Par3 does not bypass UAC.`,
        });
      }
      if (target.executableName) {
        yield* ensureAppApproved(caller, {
          toolName: "computer_focus_window",
          appName: target.executableName,
          windowTitle: target.title || null,
        });
      }
      const focused = yield* withInputSafety(epoch, driver.focusWindow({ windowId: target.id }));
      yield* setTargetApp(caller.threadId, focused.executableName);
      return { ok: true, window: focused };
    }),

    openApp: Effect.fn("ComputerUseService.openApp")(function* (caller, input) {
      const epoch = yield* assertPermissionsAndAcquireLock(caller, "computer_open_app");
      const appName = normalizeAppExecutable(input.app);
      yield* ensureAppApproved(caller, {
        toolName: "computer_open_app",
        appName: appName || input.app,
        windowTitle: null,
      });
      yield* ensureSensitiveConfirmed(caller, {
        toolName: "computer_open_app",
        explicitReason: riskyLaunchReason(input.app, input.args ?? []),
      });
      const opened = yield* withInputSafety(
        epoch,
        driver.openApp({
          app: input.app,
          args: input.args ?? [],
        }),
      );
      yield* setTargetApp(caller.threadId, appName);
      return {
        ok: true,
        processId: opened.processId,
        detail: `Launched ${input.app} (pid ${opened.processId}).`,
      };
    }),
  });
});

export const layer = Layer.effect(ComputerUseService, make());

export const layerWithConfig = (config: ComputerUseServiceConfig) =>
  Layer.effect(ComputerUseService, make(config));
