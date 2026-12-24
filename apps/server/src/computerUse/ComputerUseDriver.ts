import {
  type ComputerUseBounds,
  type ComputerUseDisplay,
  ComputerUseError,
  type ComputerUseMouseButton,
  type ComputerUseWindow,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export interface DriverCaptureResult {
  readonly png: Uint8Array;
  readonly captureBounds: ComputerUseBounds;
  readonly imageWidth: number;
  readonly imageHeight: number;
}

export interface DriverFocusWindowInput {
  readonly windowId?: string | undefined;
  readonly titleContains?: string | undefined;
  readonly executableName?: string | undefined;
}

export class ComputerUseDriver extends Context.Service<
  ComputerUseDriver,
  {
    readonly supported: boolean;
    readonly unsupportedReason: string | null;
    readonly listDisplays: () => Effect.Effect<ReadonlyArray<ComputerUseDisplay>, ComputerUseError>;
    readonly captureRegion: (input: {
      readonly bounds: ComputerUseBounds;
      readonly targetWidth: number;
      readonly targetHeight: number;
    }) => Effect.Effect<DriverCaptureResult, ComputerUseError>;
    readonly mouseMove: (input: {
      readonly x: number;
      readonly y: number;
    }) => Effect.Effect<void, ComputerUseError>;
    readonly mouseClick: (input: {
      readonly x: number;
      readonly y: number;
      readonly button: ComputerUseMouseButton;
      readonly doubleClick: boolean;
    }) => Effect.Effect<void, ComputerUseError>;
    readonly mouseDrag: (input: {
      readonly fromX: number;
      readonly fromY: number;
      readonly toX: number;
      readonly toY: number;
      readonly button: ComputerUseMouseButton;
      readonly steps: number;
    }) => Effect.Effect<void, ComputerUseError>;
    readonly mouseScroll: (input: {
      readonly x: number;
      readonly y: number;
      readonly deltaX: number;
      readonly deltaY: number;
    }) => Effect.Effect<void, ComputerUseError>;
    readonly typeText: (input: {
      readonly text: string;
      readonly delayMs: number;
      /** Stop if the foreground window stops belonging to this process. */
      readonly expectedProcessId?: number | undefined;
    }) => Effect.Effect<{ readonly pasted: boolean }, ComputerUseError>;
    readonly pressKeys: (input: {
      readonly keys: ReadonlyArray<string>;
      readonly holdMs: number;
      readonly expectedProcessId?: number | undefined;
    }) => Effect.Effect<void, ComputerUseError>;
    readonly listWindows: (input: {
      readonly includeMinimized: boolean;
    }) => Effect.Effect<ReadonlyArray<ComputerUseWindow>, ComputerUseError>;
    readonly focusWindow: (
      input: DriverFocusWindowInput,
    ) => Effect.Effect<ComputerUseWindow, ComputerUseError>;
    readonly openApp: (input: {
      readonly app: string;
      readonly args: ReadonlyArray<string>;
    }) => Effect.Effect<{ readonly processId: number }, ComputerUseError>;
    readonly getWindowAtPoint: (input: {
      readonly x: number;
      readonly y: number;
    }) => Effect.Effect<ComputerUseWindow | null, ComputerUseError>;
    readonly getForegroundWindow: () => Effect.Effect<ComputerUseWindow | null, ComputerUseError>;
    readonly releaseAllInput: () => Effect.Effect<void>;
    readonly abortActiveAction: () => Effect.Effect<void>;
    readonly registerEmergencyStopHotkey: (input: {
      readonly shortcut: string | null;
      readonly onTriggered: (reason: string) => void;
    }) => Effect.Effect<boolean>;
  }
>()("t3/computerUse/ComputerUseDriver") {}

export const makeUnsupportedDriver = (platform: string) => {
  const unsupportedReason = `Desktop computer use is currently implemented for Windows only (host platform: ${platform}).`;
  // Untraced: all methods are immediate unsupported-platform stubs.
  const failUnsupported = Effect.fnUntraced(function* <A>(): Effect.fn.Return<A, ComputerUseError> {
    return yield* new ComputerUseError({
      code: "unsupported_platform",
      reason: unsupportedReason,
    });
  });
  return ComputerUseDriver.of({
    supported: false,
    unsupportedReason,
    listDisplays: Effect.fnUntraced(function* () {
      return yield* failUnsupported<ReadonlyArray<ComputerUseDisplay>>();
    }),
    captureRegion: Effect.fnUntraced(function* () {
      return yield* failUnsupported<DriverCaptureResult>();
    }),
    mouseMove: Effect.fnUntraced(function* () {
      return yield* failUnsupported<void>();
    }),
    mouseClick: Effect.fnUntraced(function* () {
      return yield* failUnsupported<void>();
    }),
    mouseDrag: Effect.fnUntraced(function* () {
      return yield* failUnsupported<void>();
    }),
    mouseScroll: Effect.fnUntraced(function* () {
      return yield* failUnsupported<void>();
    }),
    typeText: Effect.fnUntraced(function* () {
      return yield* failUnsupported<{ readonly pasted: boolean }>();
    }),
    pressKeys: Effect.fnUntraced(function* () {
      return yield* failUnsupported<void>();
    }),
    listWindows: Effect.fnUntraced(function* () {
      return yield* failUnsupported<ReadonlyArray<ComputerUseWindow>>();
    }),
    focusWindow: Effect.fnUntraced(function* () {
      return yield* failUnsupported<ComputerUseWindow>();
    }),
    openApp: Effect.fnUntraced(function* () {
      return yield* failUnsupported<{ readonly processId: number }>();
    }),
    getWindowAtPoint: Effect.fnUntraced(function* () {
      return yield* Effect.succeed(null);
    }),
    getForegroundWindow: Effect.fnUntraced(function* () {
      return yield* Effect.succeed(null);
    }),
    releaseAllInput: Effect.fnUntraced(function* () {
      yield* Effect.void;
    }),
    abortActiveAction: Effect.fnUntraced(function* () {
      yield* Effect.void;
    }),
    registerEmergencyStopHotkey: Effect.fnUntraced(function* () {
      return yield* Effect.succeed(false);
    }),
  });
};
