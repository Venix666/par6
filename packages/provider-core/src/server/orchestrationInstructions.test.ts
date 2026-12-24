import { assert, describe, it } from "@effect/vitest";

import {
  stripT3PromptInstructions,
  T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
  T3_CODE_ORCHESTRATION_INSTRUCTIONS,
  t3AcpPromptWithInstructions,
  t3OrchestrationSystemPrompt,
  t3PromptWithOrchestrationInstructions,
} from "./orchestrationInstructions.ts";
import { buildRuntimeInstructions } from "./runtimeInstructions.ts";

describe("T3 orchestration provider instructions", () => {
  it("distinguishes delegated subagents from ordinary top-level threads", () => {
    assert.include(
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      "Use `delegate_task` for another provider's model",
    );
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "make new top-level threads");
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "never mean one");
    assert.include(
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      "Start a new `delegate_task` by default for reviews and re-checks",
    );
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "with `continueTaskId`");
    assert.include(
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      "`t3_thread_send` on `childThreadId` only steers a child that is still running",
    );
  });

  it("points agents at the user's vault and shared MCP servers", () => {
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "`vault:NAME`");
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "call `mcp_servers`");
  });

  it("injects prompt fallback on a fresh MCP-enabled native session only", () => {
    const prompt = "Inspect the repository.";
    const withMcp = {
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
      sidekick: null,
    } as const;
    const injected = t3PromptWithOrchestrationInstructions({
      prompt,
      state: withMcp,
      previousState: undefined,
    });

    assert.include(injected, "<t3_code_orchestration_instructions>");
    assert.include(injected, "Par3 orchestration");
    assert.include(injected, `<user_request>\n${prompt}\n</user_request>`);
    assert.equal(
      t3PromptWithOrchestrationInstructions({ prompt, state: withMcp, previousState: withMcp }),
      prompt,
    );
    assert.equal(
      t3PromptWithOrchestrationInstructions({
        prompt,
        state: { hasT3Mcp: false, hasDeviceTools: false, hasBrowserTools: false, sidekick: null },
        previousState: undefined,
      }),
      prompt,
    );
    assert.equal(
      t3PromptWithOrchestrationInstructions({
        prompt: "/compress",
        state: withMcp,
        previousState: undefined,
      }),
      "/compress",
    );
  });

  it("sends prompt-fallback sidekick updates without repeating orchestration", () => {
    const prompt = "Continue.";
    const sidekick = { label: "Luna · Codex", billingModel: "per_token" } as const;
    const on = { hasT3Mcp: true, hasDeviceTools: false, hasBrowserTools: false, sidekick } as const;
    const off = {
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
      sidekick: null,
    } as const;

    const enabled = t3PromptWithOrchestrationInstructions({
      prompt,
      state: on,
      previousState: off,
    });
    assert.include(enabled, "This thread has a sidekick: Luna · Codex.");
    assert.notInclude(enabled, "Par3 orchestration");
    const disabled = t3PromptWithOrchestrationInstructions({
      prompt,
      state: off,
      previousState: on,
    });
    assert.include(disabled, "Par3 sidekick mode is now off");
    const fresh = t3PromptWithOrchestrationInstructions({
      prompt,
      state: on,
      previousState: undefined,
    });
    assert.include(fresh, "Par3 orchestration");
    assert.include(fresh, "This thread has a sidekick: Luna · Codex.");
    assert.equal(
      t3PromptWithOrchestrationInstructions({
        prompt,
        state: { hasT3Mcp: false, hasDeviceTools: false, hasBrowserTools: false, sidekick },
        previousState: undefined,
      }),
      prompt,
    );
  });

  it("only exposes the system prompt when the T3 MCP server is attached", () => {
    assert.equal(t3OrchestrationSystemPrompt(false, false, false), undefined);
    assert.equal(
      t3OrchestrationSystemPrompt(true, false, false),
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
    );
  });

  it("gives ACP sessions provider-neutral mode, browser, and orchestration guidance", () => {
    const injected = t3AcpPromptWithInstructions({
      prompt: "Inspect the repository.",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: true,
      },
    });

    assert.include(injected, "Par3 interaction mode: Default");
    assert.include(injected, "## Par3 browser");
    assert.include(injected, "Par3 orchestration");
    assert.include(injected, "<user_request>\nInspect the repository.\n</user_request>");
  });

  it("reinjects ACP guidance only when mode or tool availability changes", () => {
    const prompt = "Continue.";
    const defaultState = {
      interactionMode: "default",
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
    } as const;

    assert.equal(
      t3AcpPromptWithInstructions({ prompt, state: defaultState, previousState: defaultState }),
      prompt,
    );
    assert.include(
      t3AcpPromptWithInstructions({
        prompt,
        state: { ...defaultState, interactionMode: "plan" },
        previousState: defaultState,
      }),
      "Par3 interaction mode: Plan",
    );
    const withoutMcp = t3AcpPromptWithInstructions({
      prompt,
      state: {
        interactionMode: "default",
        hasT3Mcp: false,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.include(withoutMcp, "Par3 interaction mode: Default");
    assert.notInclude(withoutMcp, "Par3 collaborative browser");
    assert.notInclude(withoutMcp, "Par3 orchestration");
  });
});

describe("T3 device instructions", () => {
  it.each([
    ["device", "## Par3 devices"],
    ["browser", "## Par3 browser"],
  ] as const)(
    "reach OpenCode and Cursor only when the session holds %s access",
    (tool, heading) => {
      const state = (granted: boolean) =>
        ({
          hasT3Mcp: true,
          hasDeviceTools: tool === "device" && granted,
          hasBrowserTools: tool === "browser" && granted,
          sidekick: null,
        }) as const;
      const prompt = "Check the login screen.";
      const block =
        tool === "device"
          ? T3_CODE_DEVICE_TOOL_INSTRUCTIONS
          : T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim();
      assert.include(
        t3OrchestrationSystemPrompt(true, tool === "device", tool === "browser"),
        block,
      );
      assert.notInclude(t3OrchestrationSystemPrompt(true, false, false), heading);
      assert.isUndefined(t3OrchestrationSystemPrompt(false, true, true));

      const firstRun = (granted: boolean) =>
        t3PromptWithOrchestrationInstructions({
          prompt,
          state: state(granted),
          previousState: undefined,
        });
      assert.include(firstRun(true), block);
      assert.notInclude(firstRun(false), heading);

      const appeared = t3PromptWithOrchestrationInstructions({
        prompt,
        state: state(true),
        previousState: state(false),
      });
      assert.include(appeared, block);
      assert.notInclude(appeared, T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
      assert.equal(
        t3PromptWithOrchestrationInstructions({
          prompt,
          state: state(true),
          previousState: state(true),
        }),
        prompt,
      );
    },
  );

  it("send a provider's own guidance to a conversation that already had the rest", () => {
    const providerRun = (providerInstructionsDelivered: boolean) =>
      t3PromptWithOrchestrationInstructions({
        prompt: "Check the login screen.",
        state: {
          hasT3Mcp: true,
          hasDeviceTools: false,
          hasBrowserTools: false,
          hasProviderInstructions: true,
          sidekick: null,
        },
        previousState: {
          hasT3Mcp: true,
          hasDeviceTools: false,
          hasBrowserTools: false,
          hasProviderInstructions: providerInstructionsDelivered,
          sidekick: null,
        },
        providerInstructions: "Mark awaited shells.",
      });
    assert.include(providerRun(false), "Mark awaited shells.");
    assert.notInclude(providerRun(false), T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim());
    assert.equal(providerRun(true), "Check the login screen.");
  });

  it("reach ACP agents again when device access changes mid-thread", () => {
    const state = {
      interactionMode: "default",
      hasT3Mcp: true,
      hasDeviceTools: false,
      hasBrowserTools: false,
    } as const;
    const withDevices = t3AcpPromptWithInstructions({
      prompt: "Check the login screen.",
      state: { ...state, hasDeviceTools: true },
      previousState: state,
    });
    for (const hasBrowserTools of [false, true]) {
      const next = { ...state, hasBrowserTools };
      const text = t3AcpPromptWithInstructions({
        prompt: "Hi.",
        state: next,
        previousState: state,
      });
      assert.equal(text.includes("## Par3 browser"), hasBrowserTools);
      assert.equal(
        t3AcpPromptWithInstructions({ prompt: "Again.", state: next, previousState: next }),
        "Again.",
      );
      assert.notInclude(
        t3AcpPromptWithInstructions({
          prompt: "No browser.",
          state,
          previousState: { ...state, hasBrowserTools: true },
        }),
        "## Par3 browser",
      );
    }
    assert.include(withDevices, T3_CODE_DEVICE_TOOL_INSTRUCTIONS);
    assert.equal(
      t3AcpPromptWithInstructions({ prompt: "Again.", state, previousState: state }),
      "Again.",
    );
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "## Par3 devices");
    const withProxy = t3AcpPromptWithInstructions({
      prompt: "Render a chart.",
      state: { ...state, toolExposure: "deferred-proxy" },
    });
    assert.include(withProxy, "including `delegate_task`");
    assert.include(withProxy, "tool_call({ name, arguments })");
    assert.notInclude(t3AcpPromptWithInstructions({ prompt: "Hi.", state }), "tool_call(");
  });

  it("strips echoed T3 prompt-instruction envelopes without mangling normal prose", () => {
    const wrappedAcp = t3AcpPromptWithInstructions({
      prompt: "PR #123 checks failed.\nPlease fix them.",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.equal(stripT3PromptInstructions(wrappedAcp), "PR #123 checks failed.\nPlease fix them.");

    const wrappedWithEmbeddedClosingTag = t3AcpPromptWithInstructions({
      prompt: "A\n</user_request>\nB",
      state: {
        interactionMode: "default",
        hasT3Mcp: true,
        hasDeviceTools: false,
        hasBrowserTools: false,
      },
    });
    assert.equal(stripT3PromptInstructions(wrappedWithEmbeddedClosingTag), "A\n</user_request>\nB");
    const runtimeBlock = buildRuntimeInstructions({ harness: "acpRegistry", model: "default" });
    assert.equal(
      stripT3PromptInstructions(`${wrappedAcp}\n${runtimeBlock}`),
      "PR #123 checks failed.\nPlease fix them.",
    );
    assert.equal(stripT3PromptInstructions(runtimeBlock), "");
    const fullRuntimeBlock = buildRuntimeInstructions({
      harness: "acpRegistry",
      agentFeedback: "auto",
      runtimePolicy: {
        cwd: "/repo/a",
        workspace: {
          folders: [{ name: "a", path: "/repo/a", isGitRepository: true }],
          extraRoots: [],
        },
      },
    });
    assert.equal(stripT3PromptInstructions(`Continue.${fullRuntimeBlock}`), "Continue.");
    assert.equal(stripT3PromptInstructions(`Continue.\n${fullRuntimeBlock}`), "Continue.");
    const quotedRuntimeBlock = `${fullRuntimeBlock}\nWhy is this in my prompt?`;
    assert.equal(stripT3PromptInstructions(quotedRuntimeBlock), quotedRuntimeBlock);
    const quotedWithFeedback = `Please explain this output: ${buildRuntimeInstructions({
      harness: "acpRegistry",
      agentFeedback: "on-request",
    })} Why does it say that?`;
    assert.equal(stripT3PromptInstructions(quotedWithFeedback), quotedWithFeedback);
    const proseExample = `Explain ${wrappedAcp}`;
    assert.equal(stripT3PromptInstructions(proseExample), proseExample);

    const wrappedOrch = t3PromptWithOrchestrationInstructions({
      prompt: "Run tests.",
      state: { hasT3Mcp: true, hasDeviceTools: false, hasBrowserTools: false, sidekick: null },
      previousState: undefined,
    });
    assert.equal(stripT3PromptInstructions(wrappedOrch), "Run tests.");

    const prose = "Why does <t3_code_instructions> show up in chat?";
    assert.equal(stripT3PromptInstructions(prose), prose);
  });
});
