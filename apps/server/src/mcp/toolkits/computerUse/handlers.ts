import { ComputerUseError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ComputerUseService from "../../../computerUse/ComputerUseService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  ComputerUseScreenshotToolkit,
  ComputerUseStandardToolkit,
  type ComputerUseToolkit,
} from "./tools.ts";

const resolveLocalCaller = Effect.fn("computerUseHandlers.resolveLocalCaller")(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread === undefined || scope.client !== undefined) {
    return yield* new ComputerUseError({
      code: "outside_client_denied",
      reason:
        "Computer use tools are local to Par3 threads on this machine and cannot be called by outside MCP clients.",
    });
  }
  const computerUse = Option.getOrUndefined(
    yield* Effect.serviceOption(ComputerUseService.ComputerUseService),
  );
  if (computerUse === undefined) {
    return yield* new ComputerUseError({
      code: "unsupported_platform",
      reason: "Computer use service is not available on this server.",
    });
  }
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const callerThread = scope.thread;
  const shell = yield* threads.getThreadShell(callerThread.threadId).pipe(
    Effect.tapError((cause) =>
      Effect.logWarning("Failed to read thread shell for computer-use authorization", {
        threadId: callerThread.threadId,
        cause,
      }),
    ),
    Effect.mapError(
      () =>
        new ComputerUseError({
          code: "driver_error",
          reason: "Unable to read the calling thread's computer-use settings.",
        }),
    ),
  );
  if (shell === null || shell.deletedAt !== null) {
    return yield* new ComputerUseError({
      code: "thread_disabled",
      reason: "Calling thread is no longer active.",
    });
  }
  if (shell.linkOrigin !== undefined) {
    return yield* new ComputerUseError({
      code: "outside_client_denied",
      reason: "Linked remote environments cannot control this local machine's desktop.",
    });
  }
  const caller: ComputerUseService.ComputerUseCaller = {
    threadId: shell.id,
    threadTitle: shell.title,
    computerUseEnabled: shell.computerUseEnabled === true,
    isSubagent:
      scope.thread.subagent === true ||
      shell.lineage.relationshipToParent === "subagent" ||
      shell.lineage.parentThreadId !== null,
  };
  return { computerUse, caller };
});

const handlers = {
  computer_screenshot: McpToolAccess.readsAsCaller((input) =>
    resolveLocalCaller().pipe(
      Effect.flatMap(({ computerUse, caller }) => computerUse.screenshot(caller, input)),
    ),
  ),
  computer_list_displays: McpToolAccess.readsAsCaller((input) =>
    resolveLocalCaller().pipe(
      Effect.flatMap(({ computerUse, caller }) => computerUse.listDisplays(caller, input)),
    ),
  ),
  computer_mouse_move: McpToolAccess.actsAsCaller((input) =>
    resolveLocalCaller().pipe(
      Effect.flatMap(({ computerUse, caller }) => computerUse.mouseMove(caller, input)),
    ),
  ),
  computer_click: McpToolAccess.actsAsCaller((input) =>
    resolveLocalCaller().pipe(
      Effect.flatMap(({ computerUse, caller }) => computerUse.click(caller, input)),
    ),
  ),
  computer_drag: McpToolAccess.actsAsCaller((input) =>
    resolveLocalCaller().pipe(
      Effect.flatMap(({ computerUse, caller }) => computerUse.drag(caller, input)),
    ),
  ),
  computer_scroll: McpToolAccess.actsAsCaller((input) =>
    resolveLocalCaller().pipe(
      Effect.flatMap(({ computerUse, caller }) => computerUse.scroll(caller, input)),
    ),
  ),
  computer_type_text: McpToolAccess.actsAsCaller((input) =>
    resolveLocalCaller().pipe(
      Effect.flatMap(({ computerUse, caller }) => computerUse.typeText(caller, input)),
    ),
  ),
  computer_press_keys: McpToolAccess.actsAsCaller((input) =>
    resolveLocalCaller().pipe(
      Effect.flatMap(({ computerUse, caller }) => computerUse.pressKeys(caller, input)),
    ),
  ),
  computer_wait: McpToolAccess.readsAsCaller((input) =>
    resolveLocalCaller().pipe(
      Effect.flatMap(({ computerUse, caller }) => computerUse.wait(caller, input)),
    ),
  ),
  computer_list_windows: McpToolAccess.readsAsCaller((input) =>
    resolveLocalCaller().pipe(
      Effect.flatMap(({ computerUse, caller }) => computerUse.listWindows(caller, input)),
    ),
  ),
  computer_focus_window: McpToolAccess.actsAsCaller((input) =>
    resolveLocalCaller().pipe(
      Effect.flatMap(({ computerUse, caller }) => computerUse.focusWindow(caller, input)),
    ),
  ),
  computer_open_app: McpToolAccess.actsAsCaller((input) =>
    resolveLocalCaller().pipe(
      Effect.flatMap(({ computerUse, caller }) => computerUse.openApp(caller, input)),
    ),
  ),
} satisfies McpToolAccess.Handlers<typeof ComputerUseToolkit.tools>;

const { computer_screenshot, ...standardHandlers } = handlers;

export const layerStandard = McpToolAccess.toLayer(ComputerUseStandardToolkit, standardHandlers);

export const layerScreenshot = McpToolAccess.toLayer(ComputerUseScreenshotToolkit, {
  computer_screenshot,
});
