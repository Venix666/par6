import { describe, expect, it } from "@effect/vitest";
import {
  type ComputerUseApprovalKind,
  type ComputerUseApprovalRequest,
  ComputerUseError,
  type ComputerUseState,
  type OrchestrationV2DomainEvent,
  type ComputerUseWindow,
  ThreadId,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ComputerUseRunReactor from "./ComputerUseRunReactor.ts";
import {
  type ComputerUseCaller,
  ComputerUseService,
  layerWithConfig,
} from "./ComputerUseService.ts";
import {
  DEFAULT_FAKE_WINDOWS,
  type FakeComputerUseDriverController,
  type FakeComputerUseDriverOptions,
  makeFakeComputerUseDriver,
} from "./FakeComputerUseDriver.ts";

const makeCaller = (overrides: Partial<ComputerUseCaller> = {}): ComputerUseCaller => ({
  threadId: ThreadId.make("thread-a"),
  threadTitle: "Thread A",
  computerUseEnabled: true,
  isSubagent: false,
  ...overrides,
});

const makeWindow = (overrides: Partial<ComputerUseWindow> = {}): ComputerUseWindow => ({
  id: "2001",
  title: "Untitled - Notepad",
  processId: 5001,
  executableName: "notepad.exe",
  executablePath: "C:\\Windows\\System32\\notepad.exe",
  bounds: { x: 100, y: 100, width: 800, height: 600 },
  focused: true,
  minimized: false,
  elevated: false,
  ...overrides,
});

interface TestHarness {
  readonly service: ComputerUseService["Service"];
  readonly driver: FakeComputerUseDriverController;
  readonly updates: Queue.Queue<ComputerUseState>;
  readonly awaitState: (
    predicate: (state: ComputerUseState) => boolean,
  ) => Effect.Effect<ComputerUseState>;
  readonly awaitNextApproval: (
    predicate?: (request: ComputerUseApprovalRequest) => boolean,
  ) => Effect.Effect<ComputerUseApprovalRequest>;
  readonly approveNext: (
    expectedKind: ComputerUseApprovalKind,
    predicate?: ((request: ComputerUseApprovalRequest) => boolean) | undefined,
  ) => Effect.Effect<ComputerUseApprovalRequest, ComputerUseError>;
  readonly denyNext: (
    expectedKind: ComputerUseApprovalKind,
    predicate?: ((request: ComputerUseApprovalRequest) => boolean) | undefined,
  ) => Effect.Effect<ComputerUseApprovalRequest, ComputerUseError>;
}

const makeHarness = (
  options: {
    readonly enableComputerUse?: boolean;
    readonly allowSidekickComputerUse?: boolean;
    readonly approvalTimeout?: Duration.Duration;
    readonly driverOptions?: FakeComputerUseDriverOptions;
  } = {},
) =>
  Effect.gen(function* () {
    const driver = makeFakeComputerUseDriver(options.driverOptions);
    const settingsLayer = ServerSettings.layerTest({
      enableComputerUse: options.enableComputerUse ?? true,
      allowSidekickComputerUse: options.allowSidekickComputerUse ?? false,
    });
    const serviceLayer = layerWithConfig({
      approvalTimeout: options.approvalTimeout ?? Duration.seconds(30),
    }).pipe(Layer.provide(Layer.mergeAll(driver.layer, settingsLayer)));

    const service = yield* ComputerUseService.pipe(Effect.provide(serviceLayer));
    const updates = yield* Queue.unbounded<ComputerUseState>();
    const stream = yield* service.subscribeState;
    const subscribed = yield* Deferred.make<void>();
    yield* stream.pipe(
      Stream.runForEach((state) =>
        Queue.offer(updates, state).pipe(Effect.andThen(Deferred.succeed(subscribed, undefined))),
      ),
      Effect.forkScoped,
    );
    yield* Deferred.await(subscribed);
    // Allow the forked subscriber to advance from the initial snapshot to PubSub subscription.
    yield* Effect.yieldNow;

    const seenApprovalIds = new Set<string>();

    const awaitState = (predicate: (state: ComputerUseState) => boolean) =>
      Stream.fromQueue(updates).pipe(
        Stream.filter(predicate),
        Stream.runHead,
        Effect.map((maybeState) => Option.getOrThrow(maybeState)),
      );

    const awaitNextApproval = (
      predicate: (request: ComputerUseApprovalRequest) => boolean = () => true,
    ) =>
      awaitState((state) =>
        state.pendingApprovals.some(
          (request) => !seenApprovalIds.has(request.id) && predicate(request),
        ),
      ).pipe(
        Effect.map((state) => {
          const match = state.pendingApprovals.find(
            (request) => !seenApprovalIds.has(request.id) && predicate(request),
          );
          if (!match) {
            throw new Error("Expected matching pending approval request.");
          }
          seenApprovalIds.add(match.id);
          return match;
        }),
      );

    const respondNext = (
      approved: boolean,
      expectedKind: ComputerUseApprovalKind,
      predicate: (request: ComputerUseApprovalRequest) => boolean = () => true,
    ) =>
      Effect.gen(function* () {
        const request = yield* awaitNextApproval(predicate);
        expect(request.kind).toBe(expectedKind);
        yield* service.respondApproval({ requestId: request.id, approved });
        return request;
      });

    return {
      service,
      driver,
      updates,
      awaitState,
      awaitNextApproval,
      approveNext: (
        expectedKind: ComputerUseApprovalKind,
        predicate?: ((request: ComputerUseApprovalRequest) => boolean) | undefined,
      ) => respondNext(true, expectedKind, predicate),
      denyNext: (
        expectedKind: ComputerUseApprovalKind,
        predicate?: ((request: ComputerUseApprovalRequest) => boolean) | undefined,
      ) => respondNext(false, expectedKind, predicate),
    } satisfies TestHarness;
  });

const grantInitialControl = (harness: TestHarness, caller: ComputerUseCaller) =>
  Effect.gen(function* () {
    const displaysFiber = yield* Effect.forkChild(harness.service.listDisplays(caller, {}));
    yield* harness.approveNext("initial_control", (req) => req.threadId === caller.threadId);
    yield* Fiber.join(displaysFiber);
  });

const allowAllApps = (harness: TestHarness, caller: ComputerUseCaller) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(harness.service.listDisplays(caller, {}));
    const request = yield* harness.awaitNextApproval();
    yield* harness.service.respondApproval({
      requestId: request.id,
      approved: true,
      allowThread: true,
    });
    yield* Fiber.join(fiber);
  });

describe("ComputerUseService", () => {
  it.effect(
    "fails with disabled when global setting is off and thread_disabled when thread toggle is off",
    () =>
      Effect.gen(function* () {
        const disabledHarness = yield* makeHarness({ enableComputerUse: false });
        const disabledError = yield* Effect.flip(
          disabledHarness.service.listDisplays(makeCaller(), {}),
        );
        expect(disabledError.code).toBe("disabled");
        expect(disabledHarness.driver.actions).toHaveLength(0);

        const threadDisabledHarness = yield* makeHarness({ enableComputerUse: true });
        const threadDisabledError = yield* Effect.flip(
          threadDisabledHarness.service.listDisplays(makeCaller({ computerUseEnabled: false }), {}),
        );
        expect(threadDisabledError.code).toBe("thread_disabled");
        expect(threadDisabledHarness.driver.actions).toHaveLength(0);
      }),
  );

  it.effect(
    "denies sidekicks when allowSidekickComputerUse is false and allows them after approval when true",
    () =>
      Effect.gen(function* () {
        const sidekick = makeCaller({
          threadId: ThreadId.make("thread-sidekick"),
          threadTitle: "Sidekick",
          isSubagent: true,
        });

        const deniedHarness = yield* makeHarness({
          enableComputerUse: true,
          allowSidekickComputerUse: false,
        });
        const deniedError = yield* Effect.flip(deniedHarness.service.listDisplays(sidekick, {}));
        expect(deniedError.code).toBe("sidekick_denied");

        const allowedHarness = yield* makeHarness({
          enableComputerUse: true,
          allowSidekickComputerUse: true,
        });
        const fiber = yield* Effect.forkChild(allowedHarness.service.listDisplays(sidekick, {}));
        const approval = yield* allowedHarness.approveNext("initial_control");
        expect(approval.threadId).toBe(sidekick.threadId);
        const result = yield* Fiber.join(fiber);
        expect(result.displays.length).toBeGreaterThan(0);
      }),
  );

  it.effect(
    "requires first-control approval once per thread and fails with approval_denied when rejected",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const caller = makeCaller();

        // Rejecting initial control fails with approval_denied.
        const deniedFiber = yield* Effect.forkChild(harness.service.listDisplays(caller, {}));
        yield* harness.denyNext("initial_control");
        const deniedError = yield* Effect.flip(Fiber.join(deniedFiber));
        expect(deniedError.code).toBe("approval_denied");
        expect((yield* harness.service.getState).activeController).toBeNull();

        // Approving initial control unblocks and remembers approval for subsequent calls.
        const approveFiber = yield* Effect.forkChild(harness.service.listDisplays(caller, {}));
        yield* harness.approveNext("initial_control");
        yield* Fiber.join(approveFiber);

        const secondResult = yield* harness.service.listWindows(caller, {});
        expect(secondResult.windows).toEqual(DEFAULT_FAKE_WINDOWS);
        expect((yield* harness.service.getState).pendingApprovals).toHaveLength(0);
      }),
  );

  it.effect(
    "prompts new_app for openApp, focusWindow, click, and typeText, remembers per thread, and honors denial",
    () =>
      Effect.gen(function* () {
        const notepad = makeWindow({
          id: "1001",
          title: "Notes - Notepad",
          executableName: "notepad.exe",
          bounds: { x: 100, y: 100, width: 600, height: 400 },
          focused: true,
        });
        const calc = makeWindow({
          id: "1002",
          title: "Calculator",
          executableName: "calc.exe",
          bounds: { x: 900, y: 100, width: 400, height: 500 },
          focused: false,
        });
        const harness = yield* makeHarness({
          driverOptions: { windows: [notepad, calc] },
        });
        const caller = makeCaller();
        yield* grantInitialControl(harness, caller);

        // 1. openApp prompts for new_app and remembers paint.exe on repeat.
        const openDeniedFiber = yield* Effect.forkChild(
          harness.service.openApp(caller, { app: "mspaint.exe" }),
        );
        const openDeniedReq = yield* harness.denyNext("new_app");
        expect(openDeniedReq.appName).toBe("mspaint.exe");
        const openDeniedErr = yield* Effect.flip(Fiber.join(openDeniedFiber));
        expect(openDeniedErr.code).toBe("approval_denied");
        expect(harness.driver.actions).toHaveLength(0);

        const openFiber = yield* Effect.forkChild(
          harness.service.openApp(caller, { app: "mspaint.exe" }),
        );
        yield* harness.approveNext("new_app");
        const opened = yield* Fiber.join(openFiber);
        expect(opened.ok).toBe(true);
        yield* harness.service.openApp(caller, { app: "mspaint.exe" });

        // 2. focusWindow prompts for calc.exe and remembers it.
        const focusDeniedFiber = yield* Effect.forkChild(
          harness.service.focusWindow(caller, { executableName: "calc.exe" }),
        );
        const focusDeniedReq = yield* harness.denyNext("new_app");
        expect(focusDeniedReq.appName).toBe("calc.exe");
        expect((yield* Effect.flip(Fiber.join(focusDeniedFiber))).code).toBe("approval_denied");
        expect(harness.driver.actions.filter((a) => a.type === "focusWindow")).toHaveLength(0);

        const focusFiber = yield* Effect.forkChild(
          harness.service.focusWindow(caller, { executableName: "calc.exe" }),
        );
        yield* harness.approveNext("new_app");
        yield* Fiber.join(focusFiber);
        yield* harness.service.focusWindow(caller, { executableName: "calc.exe" });

        // 3. click on notepad.exe prompts once, then remembers for both click and typeText.
        const clickDeniedFiber = yield* Effect.forkChild(
          harness.service.click(caller, { x: 200, y: 200, coordinateSpace: "screen" }),
        );
        const clickDeniedReq = yield* harness.denyNext("new_app");
        expect(clickDeniedReq.appName).toBe("notepad.exe");
        expect((yield* Effect.flip(Fiber.join(clickDeniedFiber))).code).toBe("approval_denied");
        expect(harness.driver.actions.filter((a) => a.type === "mouseClick")).toHaveLength(0);

        const clickFiber = yield* Effect.forkChild(
          harness.service.click(caller, { x: 200, y: 200, coordinateSpace: "screen" }),
        );
        yield* harness.approveNext("new_app");
        yield* Fiber.join(clickFiber);

        // notepad.exe is already approved for this thread so click runs without another prompt.
        yield* harness.service.click(caller, { x: 220, y: 220, coordinateSpace: "screen" });

        // 4. Keyboard input is refused when another app took the front, until the agent picks it.
        const editor = makeWindow({
          id: "1003",
          title: "Editor",
          executableName: "code.exe",
          bounds: { x: 0, y: 0, width: 1200, height: 800 },
          focused: true,
        });
        harness.driver.setWindows([editor]);

        const stolen = yield* Effect.flip(harness.service.typeText(caller, { text: "hello" }));
        expect(stolen.code).toBe("window_not_focused");
        expect(harness.driver.actions.filter((a) => a.type === "typeText")).toHaveLength(0);

        const editorFiber = yield* Effect.forkChild(
          harness.service.focusWindow(caller, { executableName: "code.exe" }),
        );
        const editorReq = yield* harness.approveNext("new_app");
        expect(editorReq.appName).toBe("code.exe");
        yield* Fiber.join(editorFiber);
        yield* harness.service.typeText(caller, { text: "hello" });

        // Already approved for this thread; succeeds without prompting.
        yield* harness.service.typeText(caller, { text: "world" });
        expect(harness.driver.actions.filter((a) => a.type === "typeText")).toHaveLength(2);
      }),
  );

  it.effect(
    "requires one-shot sensitive_action confirmation every time for explicit flag, delete keys, messaging apps, and payment/password titles",
    () =>
      Effect.gen(function* () {
        const notepad = makeWindow({
          id: "1001",
          title: "Notes - Notepad",
          executableName: "notepad.exe",
          focused: true,
        });
        const harness = yield* makeHarness({
          driverOptions: { windows: [notepad] },
        });
        const caller = makeCaller();
        yield* grantInitialControl(harness, caller);

        // Explicit requiresConfirmation triggers sensitive_action every time.
        const click1 = yield* Effect.forkChild(
          harness.service.click(caller, {
            x: 200,
            y: 200,
            coordinateSpace: "screen",
            requiresConfirmation: "Confirm submit button",
          }),
        );
        yield* harness.approveNext("new_app");
        yield* harness.approveNext("sensitive_action");
        yield* Fiber.join(click1);

        const click2 = yield* Effect.forkChild(
          harness.service.click(caller, {
            x: 200,
            y: 200,
            coordinateSpace: "screen",
            requiresConfirmation: "Confirm submit button",
          }),
        );
        yield* harness.approveNext("sensitive_action");
        yield* Fiber.join(click2);

        // shift+delete triggers sensitive_action every time.
        const del1 = yield* Effect.forkChild(
          harness.service.pressKeys(caller, { keys: ["shift", "delete"] }),
        );
        yield* harness.approveNext("sensitive_action");
        yield* Fiber.join(del1);

        const del2 = yield* Effect.forkChild(
          harness.service.pressKeys(caller, { keys: ["shift", "delete"] }),
        );
        yield* harness.approveNext("sensitive_action");
        yield* Fiber.join(del2);

        // Messaging app (slack.exe) prompts new_app once, then sensitive_action every time.
        harness.driver.setWindows([
          makeWindow({
            id: "2001",
            title: "#general - Slack",
            executableName: "slack.exe",
            focused: true,
          }),
        ]);
        const focus1 = yield* Effect.forkChild(
          harness.service.focusWindow(caller, { executableName: "slack.exe" }),
        );
        yield* harness.approveNext("new_app");
        yield* Fiber.join(focus1);
        const slack1 = yield* Effect.forkChild(harness.service.typeText(caller, { text: "hi" }));
        yield* harness.approveNext("sensitive_action");
        yield* Fiber.join(slack1);

        const slack2 = yield* Effect.forkChild(harness.service.typeText(caller, { text: "again" }));
        yield* harness.approveNext("sensitive_action");
        yield* Fiber.join(slack2);

        // Payment title triggers sensitive_action every time.
        harness.driver.setWindows([
          makeWindow({
            id: "3001",
            title: "Checkout - Payment",
            executableName: "browser.exe",
            focused: true,
          }),
        ]);
        const focus2 = yield* Effect.forkChild(
          harness.service.focusWindow(caller, { executableName: "browser.exe" }),
        );
        yield* harness.approveNext("new_app");
        yield* Fiber.join(focus2);
        const pay1 = yield* Effect.forkChild(harness.service.typeText(caller, { text: "4242" }));
        yield* harness.approveNext("sensitive_action");
        yield* Fiber.join(pay1);

        const pay2 = yield* Effect.forkChild(harness.service.typeText(caller, { text: "123" }));
        yield* harness.approveNext("sensitive_action");
        yield* Fiber.join(pay2);

        // Password title triggers sensitive_action every time.
        harness.driver.setWindows([
          makeWindow({
            id: "3002",
            title: "Sign in - Password",
            executableName: "browser.exe",
            focused: true,
          }),
        ]);
        const pwd1 = yield* Effect.forkChild(harness.service.typeText(caller, { text: "secret" }));
        yield* harness.approveNext("sensitive_action");
        yield* Fiber.join(pwd1);

        const pwd2 = yield* Effect.forkChild(harness.service.typeText(caller, { text: "secret2" }));
        yield* harness.approveNext("sensitive_action");
        yield* Fiber.join(pwd2);
      }),
  );

  it.effect(
    "refuses elevated (UAC) windows for click, focusWindow, and typeText with zero input actions",
    () =>
      Effect.gen(function* () {
        const elevated = makeWindow({
          id: "9001",
          title: "Administrator: Command Prompt",
          executableName: "cmd.exe",
          bounds: { x: 0, y: 0, width: 1000, height: 800 },
          focused: true,
          elevated: true,
        });
        const harness = yield* makeHarness({
          driverOptions: { windows: [elevated] },
        });
        const caller = makeCaller();
        yield* grantInitialControl(harness, caller);

        const clickErr = yield* Effect.flip(
          harness.service.click(caller, { x: 100, y: 100, coordinateSpace: "screen" }),
        );
        expect(clickErr.code).toBe("elevated_window");

        const focusErr = yield* Effect.flip(
          harness.service.focusWindow(caller, { windowId: elevated.id }),
        );
        expect(focusErr.code).toBe("elevated_window");

        const typeErr = yield* Effect.flip(harness.service.typeText(caller, { text: "whoami" }));
        expect(typeErr.code).toBe("elevated_window");

        expect(harness.driver.actions).toHaveLength(0);
      }),
  );

  it.effect(
    "enforces single-controller lock and allows takeover after releaseControl or emergencyStop",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const threadA = makeCaller({
          threadId: ThreadId.make("thread-a"),
          threadTitle: "Thread A",
        });
        const threadB = makeCaller({
          threadId: ThreadId.make("thread-b"),
          threadTitle: "Thread B",
        });

        yield* grantInitialControl(harness, threadA);

        const busyErr = yield* Effect.flip(harness.service.listDisplays(threadB, {}));
        expect(busyErr.code).toBe("controller_busy");

        yield* harness.service.releaseControl(threadA.threadId);
        expect((yield* harness.service.getState).activeController).toBeNull();

        yield* grantInitialControl(harness, threadB);
        expect((yield* harness.service.getState).activeController?.threadId).toBe(threadB.threadId);

        // While B holds control, A is blocked until emergencyStop.
        expect((yield* Effect.flip(harness.service.listDisplays(threadA, {}))).code).toBe(
          "controller_busy",
        );

        yield* harness.service.emergencyStop("Manual test stop");
        expect((yield* harness.service.getState).activeController).toBeNull();

        // Approvals were cleared by emergencyStop, so Thread A must be re-approved.
        yield* grantInitialControl(harness, threadA);
        expect((yield* harness.service.getState).activeController?.threadId).toBe(threadA.threadId);
      }),
  );

  it.effect(
    "releases held keys and mouse buttons when mouseClick, mouseDrag, or pressKeys fail mid-action",
    () =>
      Effect.gen(function* () {
        const notepad = makeWindow({
          id: "1001",
          title: "Notes - Notepad",
          executableName: "notepad.exe",
          bounds: { x: 0, y: 0, width: 1000, height: 800 },
          focused: true,
        });
        const harness = yield* makeHarness({
          driverOptions: { windows: [notepad] },
        });
        const caller = makeCaller();
        yield* grantInitialControl(harness, caller);

        // Approve notepad.exe on first harmless move.
        const moveFiber = yield* Effect.forkChild(
          harness.service.mouseMove(caller, { x: 100, y: 100, coordinateSpace: "screen" }),
        );
        yield* harness.approveNext("new_app");
        yield* Fiber.join(moveFiber);

        const injected = new ComputerUseError({
          code: "driver_error",
          reason: "Injected mid-action failure",
        });

        const beforeClick = harness.driver.releaseAllCount;
        harness.driver.setFailNextAction(injected, true);
        const clickErr = yield* Effect.flip(
          harness.service.click(caller, { x: 120, y: 120, coordinateSpace: "screen" }),
        );
        expect(clickErr.code).toBe("driver_error");
        expect(harness.driver.heldMouseButtons.size).toBe(0);
        expect(harness.driver.heldKeys.size).toBe(0);
        expect(harness.driver.releaseAllCount).toBeGreaterThan(beforeClick);

        const beforeDrag = harness.driver.releaseAllCount;
        harness.driver.setFailNextAction(injected, true);
        const dragErr = yield* Effect.flip(
          harness.service.drag(caller, {
            fromX: 100,
            fromY: 100,
            toX: 300,
            toY: 300,
            coordinateSpace: "screen",
          }),
        );
        expect(dragErr.code).toBe("driver_error");
        expect(harness.driver.heldMouseButtons.size).toBe(0);
        expect(harness.driver.heldKeys.size).toBe(0);
        expect(harness.driver.releaseAllCount).toBeGreaterThan(beforeDrag);

        const beforeKeys = harness.driver.releaseAllCount;
        harness.driver.setFailNextAction(injected, true);
        const keysErr = yield* Effect.flip(
          harness.service.pressKeys(caller, { keys: ["ctrl", "a"] }),
        );
        expect(keysErr.code).toBe("driver_error");
        expect(harness.driver.heldMouseButtons.size).toBe(0);
        expect(harness.driver.heldKeys.size).toBe(0);
        expect(harness.driver.releaseAllCount).toBeGreaterThan(beforeKeys);
      }),
  );

  it.effect(
    "aborts an active wait on emergency-stop hotkey, releases input, clears controller and approvals",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();
        const caller = makeCaller();
        yield* grantInitialControl(harness, caller);

        const waitFiber = yield* Effect.forkChild(harness.service.wait(caller, { ms: 10_000 }));
        // Ensure wait fiber is registered on stopSignal before triggering the hotkey.
        yield* Effect.yieldNow;

        const stoppedStateFiber = yield* Effect.forkChild(
          harness.awaitState((state) => state.lastEmergencyStopAt !== null),
        );
        harness.driver.triggerEmergencyStopHotkey("Hotkey test stop");

        const waitErr = yield* Effect.flip(Fiber.join(waitFiber));
        const stoppedState = yield* Fiber.join(stoppedStateFiber);

        expect(waitErr.code).toBe("emergency_stopped");
        expect(harness.driver.abortCount).toBeGreaterThan(0);
        expect(harness.driver.releaseAllCount).toBeGreaterThan(0);
        expect(stoppedState.activeController).toBeNull();
        expect(stoppedState.lastEmergencyStopReason).toBe("Hotkey test stop");

        // Approvals must be cleared so the next action requires fresh initial_control approval.
        const nextFiber = yield* Effect.forkChild(harness.service.listDisplays(caller, {}));
        yield* harness.approveNext("initial_control");
        yield* Fiber.join(nextFiber);
      }),
  );

  it.effect(
    "maps downscaled negative-origin left-monitor screenshot coordinates to exact physical click coordinates",
    () =>
      Effect.gen(function* () {
        const leftWindow = makeWindow({
          id: "4001",
          title: "Left Monitor App",
          executableName: "notepad.exe",
          bounds: { x: -1920, y: 0, width: 1920, height: 1080 },
          focused: true,
        });
        const harness = yield* makeHarness({
          driverOptions: { windows: [leftWindow] },
        });
        const caller = makeCaller();
        yield* grantInitialControl(harness, caller);

        const shot = yield* harness.service.screenshot(caller, {
          displayId: "display:2",
          maxDimension: 960,
        });
        expect(shot.captureBounds).toEqual({ x: -1920, y: 0, width: 1920, height: 1080 });
        expect(shot.screenshot.width).toBe(960);
        expect(shot.screenshot.height).toBe(540);
        expect(shot.dpiScale).toBe(1.5);
        expect(shot.scaleFactor).toBe(0.5);

        const clickFiber = yield* Effect.forkChild(
          harness.service.click(caller, { x: 480, y: 270 }),
        );
        yield* harness.approveNext("new_app");
        const clickResult = yield* Fiber.join(clickFiber);

        expect(clickResult.screenX).toBe(-960);
        expect(clickResult.screenY).toBe(540);
        expect(harness.driver.actions.filter((action) => action.type === "mouseClick")).toEqual([
          {
            type: "mouseClick",
            x: -960,
            y: 540,
            button: "left",
            doubleClick: false,
          },
        ]);
      }),
  );

  it.effect("puts the previous window back in front after an approval is answered", () =>
    Effect.gen(function* () {
      const notepad = makeWindow({ id: "1001", focused: true });
      const par6 = makeWindow({
        id: "1002",
        title: "Par6",
        executableName: "Par6.exe",
        focused: false,
      });
      const harness = yield* makeHarness({ driverOptions: { windows: [notepad, par6] } });
      const caller = makeCaller();

      const typeFiber = yield* Effect.forkChild(harness.service.typeText(caller, { text: "hi" }));
      const request = yield* harness.awaitNextApproval();
      // Clicking Allow brings Par6 to the front.
      harness.driver.setWindows([
        { ...notepad, focused: false },
        { ...par6, focused: true },
      ]);
      yield* harness.service.respondApproval({ requestId: request.id, approved: true });
      yield* harness.approveNext("new_app", (req) => req.appName === "notepad.exe");
      yield* Fiber.join(typeFiber);

      expect(
        harness.driver.actions.filter((a) => a.type === "focusWindow" || a.type === "typeText"),
      ).toEqual([
        { type: "focusWindow", windowId: "1001" },
        { type: "typeText", text: "hi", delayMs: 0 },
      ]);
    }),
  );

  it.effect("skips app prompts, but not sensitive ones, once allowed for the thread", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const caller = makeCaller();

      const openFiber = yield* Effect.forkChild(
        harness.service.openApp(caller, { app: "notepad.exe" }),
      );
      const first = yield* harness.awaitNextApproval();
      yield* harness.service.respondApproval({
        requestId: first.id,
        approved: true,
        allowThread: true,
      });
      yield* Fiber.join(openFiber);
      yield* harness.service.openApp(caller, { app: "mspaint.exe" });
      yield* harness.service.openApp(caller, { app: "notepad.exe" });

      const sensitive = yield* Effect.forkChild(
        harness.service.pressKeys(caller, { keys: ["shift", "delete"] }),
      );
      yield* harness.denyNext("sensitive_action");
      yield* Effect.flip(Fiber.join(sensitive));

      yield* harness.service.emergencyStop();
      const after = yield* Effect.forkChild(harness.service.listDisplays(caller, {}));
      yield* harness.denyNext("initial_control");
      expect((yield* Effect.flip(Fiber.join(after))).code).toBe("approval_denied");
    }),
  );

  it.effect("confirms shell launches and launch arguments even when all apps are allowed", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const caller = makeCaller();
      yield* allowAllApps(harness, caller);

      for (const input of [
        { app: "powershell", args: ["-Command", "Remove-Item C:/x"] },
        { app: "pwsh.exe" },
        { app: "C:/tools/cleanup.bat" },
        { app: "notepad.exe", args: ["C:/notes.txt"] },
      ]) {
        const fiber = yield* Effect.forkChild(harness.service.openApp(caller, input));
        const request = yield* harness.denyNext("sensitive_action");
        for (const arg of input.args ?? []) expect(request.summary).toContain(arg);
        expect((yield* Effect.flip(Fiber.join(fiber))).code).toBe("approval_denied");
      }
      expect(harness.driver.actions.filter((action) => action.type === "openApp")).toHaveLength(0);

      yield* harness.service.openApp(caller, { app: "notepad.exe" });
    }),
  );

  it.effect("confirms before running a command in a terminal", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        driverOptions: {
          windows: [makeWindow({ title: "Windows PowerShell", executableName: "powershell.exe" })],
        },
      });
      const caller = makeCaller();
      yield* allowAllApps(harness, caller);

      yield* harness.service.typeText(caller, { text: "dir" });
      for (const run of [
        harness.service.pressKeys(caller, { keys: ["Enter"] }),
        harness.service.typeText(caller, { text: "del x\n" }),
      ]) {
        const fiber = yield* Effect.forkChild(run);
        yield* harness.denyNext("sensitive_action");
        expect((yield* Effect.flip(Fiber.join(fiber))).code).toBe("approval_denied");
      }
      expect(harness.driver.actions.filter((action) => action.type === "pressKeys")).toHaveLength(
        0,
      );
    }),
  );

  it.effect("confirms before clicking in web mail", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        driverOptions: {
          windows: [
            makeWindow({
              title: "Inbox (3) - someone@example.com - Gmail - Google Chrome",
              executableName: "chrome.exe",
            }),
          ],
        },
      });
      const caller = makeCaller();
      yield* allowAllApps(harness, caller);

      const fiber = yield* Effect.forkChild(
        harness.service.click(caller, { x: 200, y: 200, coordinateSpace: "screen" }),
      );
      yield* harness.denyNext("sensitive_action");
      expect((yield* Effect.flip(Fiber.join(fiber))).code).toBe("approval_denied");
    }),
  );

  it.effect("reports an emergency-stop shortcut that could not be registered", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ driverOptions: { hotkeyUnavailable: true } });
      const caller = makeCaller();
      yield* grantInitialControl(harness, caller);
      expect((yield* harness.service.getState).emergencyStopUnavailable).toBe(true);
      yield* harness.service.releaseControl(caller.threadId);
      expect((yield* harness.service.getState).emergencyStopUnavailable).toBe(false);
    }),
  );

  it.effect("releases the desktop when the thread's run finishes", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const caller = makeCaller();
      yield* grantInitialControl(harness, caller);
      let activeRuns: ReadonlyArray<unknown> = [{}];
      const reactor = yield* ComputerUseRunReactor.ComputerUseRunReactor.pipe(
        Effect.provide(
          ComputerUseRunReactor.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(Orchestrator.OrchestratorV2, {} as never),
                Layer.succeed(ProjectionStore.ProjectionStoreV2, {
                  getThreadRecords: () => Effect.succeed({ runs: activeRuns }),
                } as never),
                Layer.succeed(ComputerUseService, harness.service),
              ),
            ),
          ),
        ),
      );
      const finished = {
        type: "run.updated",
        threadId: caller.threadId,
        payload: { status: "completed", startedAt: "2026-01-01T00:00:00.000Z" },
      } as unknown as OrchestrationV2DomainEvent;

      yield* reactor.handle(finished);
      expect((yield* harness.service.getState).activeController).not.toBeNull();

      activeRuns = [];
      yield* reactor.handle(finished);
      expect((yield* harness.service.getState).activeController).toBeNull();
    }),
  );
});
