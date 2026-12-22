import { NodeId, ThreadId, TurnItemId, type OrchestrationV2TurnItem } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { REDACTED_SECRET_OUTPUT, redactSecretToolOutput } from "./secretToolOutput.ts";

const now = DateTime.makeUnsafe("2026-10-06T00:00:00.000Z");

const toolItem = (
  toolName: string,
  output: unknown,
  input: unknown = { name: "API_TOKEN" },
): Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }> => ({
  id: TurnItemId.make("turn-item:tool"),
  threadId: ThreadId.make("thread:tool"),
  runId: null,
  nodeId: NodeId.make("node:tool"),
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed",
  title: null,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
  type: "dynamic_tool",
  toolName,
  input,
  output,
});

const outputOf = (item: OrchestrationV2TurnItem) =>
  item.type === "dynamic_tool" ? item.output : undefined;
const inputOf = (item: OrchestrationV2TurnItem) =>
  item.type === "dynamic_tool" ? item.input : undefined;

describe("redactSecretToolOutput", () => {
  it.each([
    "mcp__t3-code__secret_get",
    "t3-code.secret_get",
    "t3-code-thread_1_secret_get",
    "secret_get",
  ])("withholds the value %s returns", (toolName) => {
    const item = toolItem(toolName, { name: "API_TOKEN", value: "s3cret-value" });
    expect(outputOf(redactSecretToolOutput(item))).toBe(REDACTED_SECRET_OUTPUT);
  });

  it("keeps the reason a read failed, which never holds a value", () => {
    const failure = { _tag: "VaultError", reason: "not-allowed", message: "Not readable." };
    const item = toolItem("mcp__t3-code__secret_get", { isError: true, content: [failure] });
    expect(redactSecretToolOutput(item)).toBe(item);
  });

  it("leaves other tools, including other servers' secret_get, alone", () => {
    for (const toolName of ["mcp__t3-code__vault_list", "mcp__other__secret_get", "Read"]) {
      const item = toolItem(toolName, { value: "kept" });
      expect(redactSecretToolOutput(item)).toBe(item);
    }
  });

  it("leaves a call that has no output yet alone", () => {
    const item = toolItem("mcp__t3-code__secret_get", undefined);
    expect(redactSecretToolOutput(item)).toBe(item);
  });

  it.each([
    "mcp__t3-code__secret_set",
    "t3-code.secret_set",
    "t3-code-thread_1_secret_set",
    "secret_set",
  ])("withholds the value %s writes while keeping non-secret metadata", (toolName) => {
    const item = toolItem(toolName, undefined, {
      name: "API_TOKEN",
      value: "s3cret-value",
      description: "CI token",
      expiresIn: { value: 7, unit: "days" },
    });
    expect(inputOf(redactSecretToolOutput(item))).toEqual({
      name: "API_TOKEN",
      value: REDACTED_SECRET_OUTPUT,
      description: "CI token",
      expiresIn: { value: 7, unit: "days" },
    });
  });

  it("redacts secret_set values inside JSON strings, partial streams, Cursor args, and tool_call proxies", () => {
    const jsonItem = toolItem(
      "mcp__t3-code__secret_set",
      undefined,
      JSON.stringify({ name: "API_TOKEN", value: "s3cret-json" }),
    );
    expect(JSON.stringify(inputOf(redactSecretToolOutput(jsonItem)))).not.toContain("s3cret-json");

    const partialItem = toolItem(
      "mcp__t3-code__secret_set",
      undefined,
      '{"name":"API_TOKEN","value":"partial-s3cret',
    );
    expect(inputOf(redactSecretToolOutput(partialItem))).toBe(REDACTED_SECRET_OUTPUT);

    const cursorArgsItem = toolItem("mcp__t3-code__secret_set", undefined, {
      toolName: "secret_set",
      args: { name: "API_TOKEN", value: "cursor-s3cret" },
    });
    expect(JSON.stringify(inputOf(redactSecretToolOutput(cursorArgsItem)))).not.toContain(
      "cursor-s3cret",
    );

    const proxiedSet = toolItem("mcp__t3-code__tool_call", undefined, {
      name: "secret_set",
      arguments: { name: "API_TOKEN", value: "proxied-s3cret" },
    });
    expect(JSON.stringify(inputOf(redactSecretToolOutput(proxiedSet)))).not.toContain(
      "proxied-s3cret",
    );

    const proxiedGet = toolItem(
      "mcp__t3-code__tool_call",
      { name: "API_TOKEN", value: "proxied-get-s3cret" },
      { name: "secret_get", arguments: { name: "API_TOKEN" } },
    );
    expect(outputOf(redactSecretToolOutput(proxiedGet))).toBe(REDACTED_SECRET_OUTPUT);
  });

  it.each([
    { arguments: { name: "API_TOKEN", value: "sample-value" } },
    { Arguments: JSON.stringify({ value: "sample-value" }) },
    { tool_input: { arguments: { value: "sample-value" } } },
    { command: "native tool payload: sample-value" },
    { content: [{ text: "sample-value" }] },
  ])("does not retain a wrapped write or a title that echoes it", (input) => {
    const item = {
      ...toolItem("t3-code.secret_set", undefined, input),
      title: "Store sample-value",
    };
    expect(JSON.stringify(redactSecretToolOutput(item))).not.toContain("sample-value");
    expect(redactSecretToolOutput(item).title).toBeNull();
  });

  it.each([undefined, null, "", {}])(
    "keeps an untouched proxy placeholder available to stream",
    (input) => {
      const item = { ...toolItem("t3-code.tool_call", undefined), input };
      expect(redactSecretToolOutput(item)).toBe(item);
      const completed = { ...item, output: "unknown result" };
      expect(outputOf(redactSecretToolOutput(completed))).toBe(REDACTED_SECRET_OUTPUT);
    },
  );

  it("redacts an error that repeats the rejected secret_set value", () => {
    const item = toolItem(
      "secret_set",
      { isError: true, content: "rejected sample-value" },
      {
        name: "TOKEN",
        value: "sample-value",
        ignored: undefined,
      },
    );
    expect(outputOf(redactSecretToolOutput(item))).toBe(REDACTED_SECRET_OUTPUT);
    expect(inputOf(redactSecretToolOutput(item))).toEqual({
      name: "TOKEN",
      value: REDACTED_SECRET_OUTPUT,
    });
  });

  it("withholds incomplete proxies and recognizes tool_id targets without hiding unrelated proxies", () => {
    const incomplete = toolItem(
      "mcp__t3-code__tool_call",
      "sample-value",
      '{"name":"secret_set","arguments":{"value":"sample-value',
    );
    expect(inputOf(redactSecretToolOutput(incomplete))).toBe(REDACTED_SECRET_OUTPUT);
    expect(outputOf(redactSecretToolOutput(incomplete))).toBe(REDACTED_SECRET_OUTPUT);

    const wrapped = toolItem(
      "t3-code.tool_call",
      "sample-value",
      JSON.stringify({
        tool_input: { tool_id: "t3-code::secret_get", arguments: { name: "API_TOKEN" } },
      }),
    );
    expect(outputOf(redactSecretToolOutput(wrapped))).toBe(REDACTED_SECRET_OUTPUT);
    for (const toolName of [
      "t3-code-direct::tool_call",
      "t3-code-d012a2b3c4d5e6f7.tool_call",
      "mcp__editor_t3_code_deadbeef__tool_call",
    ]) {
      const nested = toolItem(toolName, "sample-value", {
        name: "dispatch",
        tool_input: { name: "secret_get", arguments: { name: "TOKEN" } },
      });
      expect(outputOf(redactSecretToolOutput(nested))).toBe(REDACTED_SECRET_OUTPUT);
    }

    const publicTool = toolItem("t3-code.tool_call", { value: "keep" }, { name: "vault_list" });
    expect(redactSecretToolOutput(publicTool)).toBe(publicTool);
  });

  it.each([
    '\'{"value":"sample-value"}\' | & $env:T3_ACP_MCP_CALL secret_set -',
    "node par3 acp-mcp-call secret_get '{}' | head -1",
    "node par3 acp-mcp-call tool_call - < arguments.json",
    'pwsh -Command & "${env:T3_ACP_MCP_CALL}" tool_call -',
    'node par3 acp-mcp-call secret_set - <<\'JSON\'\n{"value":"sample-value"}\nJSON',
  ])("withholds bridge commands and captured stdout from command snapshots", (command) => {
    const item = {
      ...toolItem("Bash", "sample-value", command),
      type: "command_execution" as const,
      input: command,
      output: "sample-value",
      title: command,
    };
    expect(redactSecretToolOutput(item)).toMatchObject({
      title: null,
      input: REDACTED_SECRET_OUTPUT,
      output: REDACTED_SECRET_OUTPUT,
    });
    const ordinary = {
      ...item,
      input: 'rg "acp-mcp-call secret_get" src',
      title: "Find references to secret_get",
    };
    expect(redactSecretToolOutput(ordinary)).toBe(ordinary);
  });
});
