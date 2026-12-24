import {
  isPar3VaultToolServer,
  isVaultBridgeCommand,
  isVaultBridgeInput,
  isVaultCodeCall,
  REDACTED_SECRET_OUTPUT,
  sensitiveVaultCall,
  vaultApprovalPrompt,
  vaultOperationInText,
} from "@t3tools/shared/vaultToolRedaction";

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

const TOOL_REFERENCE_FIELDS = [
  "tool_use_id",
  "toolUseId",
  "toolCallId",
  "callId",
  "call_id",
  "itemId",
];
const MAX_TRACKED_CALLS = 8192;
const MAX_LOG_NODES = 2048;
const MAX_LOG_DEPTH = 18;

function toolName(record: Record<string, unknown>): string | undefined {
  const args = asRecord(record.args);
  const name =
    record.toolName ??
    record.tool ??
    args?.toolName ??
    (record.type === "tool_use" ||
    record.type === "custom_tool_call" ||
    record.type === "function_call" ||
    record.type === "toolCall" ||
    record.arguments !== undefined
      ? record.name
      : undefined);
  const server =
    record.server ??
    record.serverName ??
    record.providerIdentifier ??
    args?.providerIdentifier ??
    record.namespace;
  return typeof name !== "string"
    ? undefined
    : typeof server === "string"
      ? server + "." + name
      : name;
}

function hasVaultPayload(record: Record<string, unknown>): boolean {
  const name = toolName(record);
  const args = asRecord(record.args);
  const action = record.type === "local_shell_call" ? asRecord(record.action) : undefined;
  const command = action?.command ?? record.command;
  const input =
    record.arguments ?? record.input ?? record.args ?? record.tool_input ?? record.rawArgs;
  return (
    sensitiveVaultCall(
      name,
      args?.args ?? input,
      record.result ?? record.output ?? record.visibleOutput,
    ) !== undefined ||
    isVaultCodeCall(name ?? null, input, record.metadata ?? asRecord(record.result)?.metadata) ||
    isVaultBridgeInput(record) ||
    isVaultBridgeInput(record.subject) ||
    isVaultBridgeCommand(record.title) ||
    isVaultBridgeCommand(record.prompt) ||
    (Array.isArray(command) && isVaultBridgeCommand(command.join(" ")))
  );
}

/** Correlate protocol results and deltas whose own frames carry only the tool call ID. */
export function makeVaultProtocolLogRedactor() {
  const calls = new Set<string>();
  return (event: unknown, scope: string): unknown => {
    let remaining = MAX_LOG_NODES;
    const visit = (value: unknown, depth: number): unknown => {
      if (--remaining < 0 || depth > MAX_LOG_DEPTH) return { truncated: true };
      if (typeof value === "string") {
        if (value.length > 64 * 1024) return { omittedCharacters: value.length };
        const first = value.trimStart().at(0);
        if (first !== "{" && first !== "[") return value;
        try {
          const parsed: unknown = JSON.parse(value);
          const next = visit(parsed, depth + 1);
          return next === parsed ? value : JSON.stringify(next);
        } catch {
          return value;
        }
      }
      if (Array.isArray(value)) {
        if (value.length > remaining) return { itemCount: value.length };
        const next: unknown[] = [];
        for (const element of value) {
          if (remaining <= 0) {
            next.push({ truncated: true });
            break;
          }
          next.push(visit(element, depth + 1));
        }
        return next.length === value.length && next.every((element, i) => element === value[i])
          ? value
          : next;
      }
      const record = asRecord(value);
      if (record === undefined) return value;
      if (record.method === "mcpServer/elicitation/request") {
        const params = asRecord(record.params);
        const meta = asRecord(params?._meta);
        if (params !== undefined && isPar3VaultToolServer(params.serverName)) {
          const operation = vaultOperationInText(params.message);
          return {
            ...record,
            params: visit(
              {
                ...params,
                ...(operation === undefined
                  ? {}
                  : { message: vaultApprovalPrompt(operation, meta?.tool_params) }),
                ...(meta?.tool_params === undefined
                  ? {}
                  : { _meta: { ...meta, tool_params: REDACTED_SECRET_OUTPUT } }),
              },
              depth + 1,
            ),
          };
        }
      }
      const child = asRecord(record.toolCall);
      const references = TOOL_REFERENCE_FIELDS.flatMap((field) =>
        typeof record[field] === "string" ? [scope + "\0" + record[field]] : [],
      );
      if (hasVaultPayload(record) || (child !== undefined && hasVaultPayload(child))) {
        if (typeof record.id === "string") references.push(scope + "\0" + record.id);
        for (const reference of references) {
          calls.add(reference);
          if (calls.size > MAX_TRACKED_CALLS) calls.delete(calls.values().next().value!);
        }
        return REDACTED_SECRET_OUTPUT;
      }
      if (references.some((reference) => calls.has(reference))) return REDACTED_SECRET_OUTPUT;

      const next: Record<string, unknown> = {};
      let changed = false;
      for (const key in record) {
        if (!Object.hasOwn(record, key)) continue;
        if (remaining <= 0) {
          next.truncated = true;
          changed = true;
          break;
        }
        const previous = record[key];
        const redacted = visit(previous, depth + 1);
        Object.defineProperty(next, key, { value: redacted, enumerable: true });
        changed ||= redacted !== previous;
      }
      // Claude can include the same result in both message.content and tool_use_result.
      if (changed && Object.hasOwn(record, "tool_use_result")) {
        return { ...next, tool_use_result: REDACTED_SECRET_OUTPUT };
      }
      return changed ? next : record;
    };
    try {
      return visit(event, 0);
    } catch {
      return { truncated: true };
    }
  };
}
