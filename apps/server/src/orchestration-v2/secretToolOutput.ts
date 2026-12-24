import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import {
  isVaultBridgeCommand,
  isVaultCodeCall,
  REDACTED_SECRET_OUTPUT,
  redactVaultSetInput,
  sensitiveVaultCall,
  vaultApprovalPrompt,
} from "@t3tools/shared/vaultToolRedaction";

export { REDACTED_SECRET_OUTPUT };

export function redactSecretToolOutput(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  if (item.type === "command_execution") {
    if (!isVaultBridgeCommand(item.input) && !isVaultBridgeCommand(item.title)) return item;
    return {
      ...item,
      title: null,
      input: REDACTED_SECRET_OUTPUT,
      output: REDACTED_SECRET_OUTPUT,
    };
  }
  if (item.type === "approval_request") {
    const prompt =
      vaultApprovalPrompt(undefined, item.prompt) ?? vaultApprovalPrompt(undefined, item.reason);
    if (prompt === undefined) return item;
    return {
      ...item,
      title: null,
      prompt,
      reason: REDACTED_SECRET_OUTPUT,
    };
  }
  if (item.type !== "dynamic_tool") return item;
  const call =
    isVaultBridgeCommand(item.title) ||
    isVaultBridgeCommand(item.toolName) ||
    isVaultCodeCall(item.toolName, item.input)
      ? "vault_bridge"
      : sensitiveVaultCall(item.toolName, item.input, item.output);
  switch (call) {
    case "secret_get": {
      if (
        item.title === null &&
        (item.output === undefined || compactDynamicToolOutput(item.output)?.isError === true)
      ) {
        return item;
      }
      return {
        ...item,
        title: null,
        ...(item.output === undefined || compactDynamicToolOutput(item.output)?.isError === true
          ? {}
          : { output: REDACTED_SECRET_OUTPUT }),
      };
    }
    case "secret_set":
      return {
        ...item,
        title: null,
        input: redactVaultSetInput(item.input),
        ...(item.output !== undefined &&
        (item.status === "failed" || compactDynamicToolOutput(item.output)?.isError === true)
          ? { output: REDACTED_SECRET_OUTPUT }
          : {}),
      };
    case "vault_bridge":
    case "unresolved_proxy":
      return {
        ...item,
        title: null,
        toolName: call === "vault_bridge" ? null : item.toolName,
        input: REDACTED_SECRET_OUTPUT,
        ...(item.output === undefined ? {} : { output: REDACTED_SECRET_OUTPUT }),
      };
    case undefined:
      return item;
  }
}
