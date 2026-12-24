import {
  type ComputerUseBounds,
  type ComputerUseDisplay,
  ComputerUseError,
  type ComputerUseMouseButton,
  type ComputerUseWindow,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ComputerUseDriver } from "./ComputerUseDriver.ts";
import { encodeRgbToPng } from "./PngCodec.ts";

export type RecordedDriverAction =
  | {
      readonly type: "screenshot";
      readonly bounds: ComputerUseBounds;
      readonly targetWidth: number;
      readonly targetHeight: number;
    }
  | { readonly type: "mouseMove"; readonly x: number; readonly y: number }
  | {
      readonly type: "mouseClick";
      readonly x: number;
      readonly y: number;
      readonly button: ComputerUseMouseButton;
      readonly doubleClick: boolean;
    }
  | {
      readonly type: "mouseDrag";
      readonly fromX: number;
      readonly fromY: number;
      readonly toX: number;
      readonly toY: number;
      readonly button: ComputerUseMouseButton;
      readonly steps: number;
    }
  | {
      readonly type: "mouseScroll";
      readonly x: number;
      readonly y: number;
      readonly deltaX: number;
      readonly deltaY: number;
    }
  | { readonly type: "typeText"; readonly text: string; readonly delayMs: number }
  | { readonly type: "pressKeys"; readonly keys: ReadonlyArray<string>; readonly holdMs: number }
  | { readonly type: "focusWindow"; readonly windowId: string }
  | { readonly type: "openApp"; readonly app: string; readonly args: ReadonlyArray<string> }
  | { readonly type: "releaseAllInput" }
  | { readonly type: "abortActiveAction" };

export interface FakeComputerUseDriverOptions {
  readonly displays?: ReadonlyArray<ComputerUseDisplay>;
  readonly windows?: ReadonlyArray<ComputerUseWindow>;
  readonly failNextAction?: ComputerUseError | null;
  readonly leaveHeldInputOnFailure?: boolean;
  /** Another app already owns the emergency-stop shortcut. */
  readonly hotkeyUnavailable?: boolean;
}

export interface FakeComputerUseDriverController {
  readonly driver: ComputerUseDriver["Service"];
  readonly layer: Layer.Layer<ComputerUseDriver>;
  readonly actions: Array<RecordedDriverAction>;
  readonly heldKeys: Set<string>;
  readonly heldMouseButtons: Set<ComputerUseMouseButton>;
  releaseAllCount: number;
  abortCount: number;
  registeredHotkey: string | null;
  setWindows: (windows: ReadonlyArray<ComputerUseWindow>) => void;
  setDisplays: (displays: ReadonlyArray<ComputerUseDisplay>) => void;
  setFailNextAction: (error: ComputerUseError | null, leaveHeldInput?: boolean) => void;
  triggerEmergencyStopHotkey: (reason?: string) => void;
}

const DEFAULT_FAKE_DISPLAYS: ReadonlyArray<ComputerUseDisplay> = [
  {
    id: "display:1",
    deviceName: "\\\\.\\DISPLAY1",
    primary: true,
    bounds: { x: 0, y: 0, width: 2560, height: 1440 },
    workArea: { x: 0, y: 0, width: 2560, height: 1392 },
    scaleFactor: 1.25,
  },
  {
    id: "display:2",
    deviceName: "\\\\.\\DISPLAY2",
    primary: false,
    bounds: { x: -1920, y: 0, width: 1920, height: 1080 },
    workArea: { x: -1920, y: 0, width: 1920, height: 1032 },
    scaleFactor: 1.5,
  },
];

export const DEFAULT_FAKE_WINDOWS: ReadonlyArray<ComputerUseWindow> = [
  {
    id: "1001",
    title: "Untitled - Notepad",
    processId: 4001,
    executableName: "notepad.exe",
    executablePath: "C:\\Windows\\System32\\notepad.exe",
    bounds: { x: 100, y: 100, width: 800, height: 600 },
    focused: true,
    minimized: false,
    elevated: false,
  },
];

export function makeFakeComputerUseDriver(
  options: FakeComputerUseDriverOptions = {},
): FakeComputerUseDriverController {
  let displays = [...(options.displays ?? DEFAULT_FAKE_DISPLAYS)];
  let windows = [...(options.windows ?? DEFAULT_FAKE_WINDOWS)];
  let failNextAction: ComputerUseError | null = options.failNextAction ?? null;
  let leaveHeldOnFailure = options.leaveHeldInputOnFailure ?? false;
  let hotkeyHandler: ((reason: string) => void) | null = null;
  let nextPid = 9000;

  const actions: Array<RecordedDriverAction> = [];
  const heldKeys = new Set<string>();
  const heldMouseButtons = new Set<ComputerUseMouseButton>();

  const controller: FakeComputerUseDriverController = {
    driver: undefined as unknown as ComputerUseDriver["Service"],
    layer: undefined as unknown as Layer.Layer<ComputerUseDriver>,
    actions,
    heldKeys,
    heldMouseButtons,
    releaseAllCount: 0,
    abortCount: 0,
    registeredHotkey: null,
    setWindows(next) {
      windows = [...next];
    },
    setDisplays(next) {
      displays = [...next];
    },
    setFailNextAction(error, leaveHeldInput = false) {
      failNextAction = error;
      leaveHeldOnFailure = leaveHeldInput;
    },
    triggerEmergencyStopHotkey(reason = "Global emergency-stop hotkey pressed.") {
      hotkeyHandler?.(reason);
    },
  };

  const windowAtPoint = (x: number, y: number): ComputerUseWindow | null => {
    for (const win of windows) {
      if (win.minimized) continue;
      if (
        x >= win.bounds.x &&
        x < win.bounds.x + win.bounds.width &&
        y >= win.bounds.y &&
        y < win.bounds.y + win.bounds.height
      ) {
        return win;
      }
    }
    return windows.find((win) => win.focused) ?? null;
  };

  const assertNotElevated = (
    win: ComputerUseWindow | null,
  ): Effect.Effect<void, ComputerUseError> =>
    win?.elevated
      ? Effect.fail(
          new ComputerUseError({
            code: "elevated_window",
            reason: `Cannot control elevated (Administrator / UAC) window "${win.title}" (${win.executableName}). Par3 does not bypass UAC.`,
          }),
        )
      : Effect.void;

  const consumeInjectedFailure = (held?: {
    readonly key?: string;
    readonly button?: ComputerUseMouseButton;
  }): Effect.Effect<void, ComputerUseError> => {
    if (failNextAction === null) return Effect.void;
    const error = failNextAction;
    const leaveHeld = leaveHeldOnFailure;
    failNextAction = null;
    leaveHeldOnFailure = false;
    if (leaveHeld) {
      if (held?.key) heldKeys.add(held.key);
      if (held?.button) heldMouseButtons.add(held.button);
    }
    return Effect.fail(error);
  };

  // Untraced: fake in-memory test driver methods are covered by the calling service span.
  const driver = ComputerUseDriver.of({
    supported: true,
    unsupportedReason: null,
    listDisplays: Effect.fnUntraced(function* () {
      return yield* Effect.sync(() => [...displays]);
    }),
    captureRegion: Effect.fnUntraced(function* ({ bounds, targetWidth, targetHeight }) {
      return yield* Effect.sync(() => {
        actions.push({ type: "screenshot", bounds, targetWidth, targetHeight });
        const rgb = new Uint8Array(targetWidth * targetHeight * 3);
        const png = encodeRgbToPng(rgb, targetWidth, targetHeight);
        return {
          png,
          captureBounds: bounds,
          imageWidth: targetWidth,
          imageHeight: targetHeight,
        };
      });
    }),
    mouseMove: Effect.fnUntraced(function* ({ x, y }) {
      yield* assertNotElevated(windowAtPoint(x, y));
      yield* consumeInjectedFailure();
      actions.push({ type: "mouseMove", x, y });
    }),
    mouseClick: Effect.fnUntraced(function* ({ x, y, button, doubleClick }) {
      yield* assertNotElevated(windowAtPoint(x, y));
      heldMouseButtons.add(button);
      yield* consumeInjectedFailure({ button });
      actions.push({ type: "mouseClick", x, y, button, doubleClick });
      heldMouseButtons.delete(button);
    }),
    mouseDrag: Effect.fnUntraced(function* ({ fromX, fromY, toX, toY, button, steps }) {
      yield* assertNotElevated(windowAtPoint(fromX, fromY));
      yield* assertNotElevated(windowAtPoint(toX, toY));
      heldMouseButtons.add(button);
      yield* consumeInjectedFailure({ button });
      actions.push({ type: "mouseDrag", fromX, fromY, toX, toY, button, steps });
      heldMouseButtons.delete(button);
    }),
    mouseScroll: Effect.fnUntraced(function* ({ x, y, deltaX, deltaY }) {
      yield* assertNotElevated(windowAtPoint(x, y));
      yield* consumeInjectedFailure();
      actions.push({ type: "mouseScroll", x, y, deltaX, deltaY });
    }),
    typeText: Effect.fnUntraced(function* ({ text, delayMs }) {
      yield* assertNotElevated(windows.find((win) => win.focused) ?? null);
      yield* consumeInjectedFailure({ key: "shift" });
      actions.push({ type: "typeText", text, delayMs });
      return { pasted: false };
    }),
    pressKeys: Effect.fnUntraced(function* ({ keys, holdMs }) {
      yield* assertNotElevated(windows.find((win) => win.focused) ?? null);
      for (const key of keys) heldKeys.add(key);
      const firstKey = keys[0];
      yield* consumeInjectedFailure(firstKey === undefined ? undefined : { key: firstKey });
      actions.push({ type: "pressKeys", keys: [...keys], holdMs });
      for (const key of keys) heldKeys.delete(key);
    }),
    listWindows: Effect.fnUntraced(function* ({ includeMinimized }) {
      return yield* Effect.sync(() => windows.filter((win) => includeMinimized || !win.minimized));
    }),
    focusWindow: Effect.fnUntraced(function* (input) {
      const match = windows.find((win) => {
        if (input.windowId !== undefined && win.id === input.windowId) return true;
        if (
          input.titleContains !== undefined &&
          win.title.toLowerCase().includes(input.titleContains.toLowerCase())
        ) {
          return true;
        }
        if (
          input.executableName !== undefined &&
          win.executableName.toLowerCase() === input.executableName.toLowerCase()
        ) {
          return true;
        }
        return false;
      });
      if (!match) {
        return yield* new ComputerUseError({
          code: "invalid_input",
          reason: "No matching window found.",
        });
      }
      yield* assertNotElevated(match);
      windows = windows.map((win) => ({
        ...win,
        focused: win.id === match.id,
        minimized: win.id === match.id ? false : win.minimized,
      }));
      const updated = windows.find((win) => win.id === match.id)!;
      actions.push({ type: "focusWindow", windowId: updated.id });
      return updated;
    }),
    openApp: Effect.fnUntraced(function* ({ app, args }) {
      yield* consumeInjectedFailure();
      const processId = nextPid++;
      actions.push({ type: "openApp", app, args: [...args] });
      return { processId };
    }),
    getWindowAtPoint: Effect.fnUntraced(function* ({ x, y }) {
      return yield* Effect.sync(() => windowAtPoint(x, y));
    }),
    getForegroundWindow: Effect.fnUntraced(function* () {
      return yield* Effect.sync(() => windows.find((win) => win.focused) ?? null);
    }),
    releaseAllInput: Effect.fnUntraced(function* () {
      yield* Effect.sync(() => {
        heldKeys.clear();
        heldMouseButtons.clear();
        controller.releaseAllCount += 1;
        actions.push({ type: "releaseAllInput" });
      });
    }),
    abortActiveAction: Effect.fnUntraced(function* () {
      yield* Effect.sync(() => {
        heldKeys.clear();
        heldMouseButtons.clear();
        controller.abortCount += 1;
        actions.push({ type: "abortActiveAction" });
      });
    }),
    registerEmergencyStopHotkey: Effect.fnUntraced(function* ({ shortcut, onTriggered }) {
      return yield* Effect.sync(() => {
        controller.registeredHotkey = shortcut;
        hotkeyHandler = shortcut === null ? null : onTriggered;
        return shortcut !== null && options.hotkeyUnavailable !== true;
      });
    }),
  });

  Object.assign(controller, {
    driver,
    layer: Layer.succeed(ComputerUseDriver, driver),
  });
  return controller;
}
