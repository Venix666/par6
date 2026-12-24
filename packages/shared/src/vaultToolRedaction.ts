import { resolveT3McpToolId } from "./t3McpToolPresentation.ts";

export const VAULT_VALUE_TOOLS = ["secret_get", "secret_set"] as const;
export const REDACTED_SECRET_OUTPUT = "The value of this secret is not stored by Par3.";

type VaultTool = (typeof VAULT_VALUE_TOOLS)[number];
type SensitiveCall = VaultTool | "unresolved_proxy" | "vault_bridge";

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

const PAR3_SERVER = /^(?:t3[-_ ]?code(?:[-_]direct|-[0-9a-f]{16})?|editor_t3_?code_[0-9a-f]{8})$/i;
const QUALIFIED_TOOL =
  /^(?:mcp[-_]{1,2})?(.+?)(?:__|::|[./:]|_)(secret_get|secret_set|tool_call)$/i;

export function isPar3VaultToolServer(name: unknown): boolean {
  return typeof name === "string" && PAR3_SERVER.test(name);
}

export function vaultToolName(name: unknown): VaultTool | "tool_call" | undefined {
  if (typeof name !== "string") return undefined;
  const label = name.trim();
  // ACP titles can carry whole commands, and tool-label parsing is quadratic on long whitespace.
  if (label.length > 128) return undefined;
  const qualified = QUALIFIED_TOOL.exec(label);
  const id =
    qualified && isPar3VaultToolServer(qualified[1])
      ? qualified[2]?.toLowerCase()
      : (resolveT3McpToolId(label) ?? label);
  return id === "secret_get" || id === "secret_set" || id === "tool_call" ? id : undefined;
}

export function vaultToolId(name: unknown): VaultTool | undefined {
  const id = vaultToolName(name);
  return id === "tool_call" ? undefined : id;
}

const ARGUMENT_KEYS = ["arguments", "Arguments", "args", "tool_input", "input"] as const;
const TARGET_KEYS = ["name", "tool", "toolName", "ToolName", "tool_id"] as const;

function proxyTarget(input: unknown, depth = 0): { name: string; args: unknown } | undefined {
  if (depth > 6) return undefined;
  if (typeof input === "string") return proxyTarget(parseJson(input), depth + 1);
  const record = recordOf(input);
  if (record === undefined) return undefined;
  let fallback: { name: string; args: unknown } | undefined;
  for (const key of TARGET_KEYS) {
    const value = record[key];
    if (typeof value !== "string" || value.trim() === "" || vaultToolName(value) === "tool_call")
      continue;
    const target = {
      name: value.trim(),
      args: ARGUMENT_KEYS.map((arg) => record[arg]).find((arg) => arg !== undefined),
    };
    if (vaultToolId(value) !== undefined) return target;
    fallback ??= target;
  }
  for (const key of ARGUMENT_KEYS) {
    const target = proxyTarget(record[key], depth + 1);
    if (target && vaultToolId(target.name) !== undefined) return target;
    fallback ??= target;
  }
  return fallback;
}

export function proxiedVaultTool(input: unknown): { tool: VaultTool; args: unknown } | undefined {
  const target = proxyTarget(input);
  const tool = vaultToolId(target?.name);
  return tool === undefined ? undefined : { tool, args: target?.args };
}

// An unresolved terminal proxy may read its target from stdin or a file.
export const VAULT_BRIDGE_CALL =
  /(?:^|[\s"'\\/=&(])(?:acp-mcp-call(?:\.cmd)?|\$env:T3_ACP_MCP_CALL|\$\{(?:env:)?T3_ACP_MCP_CALL\}|\$T3_ACP_MCP_CALL|%T3_ACP_MCP_CALL%)(?:\\?["'])?\s+(?:\\?["'])?(secret_get|secret_set|tool_call)(?=$|[\s"'\\;&|<>])/gi;

function bridgeCall(
  command: unknown,
): { tool: VaultTool | "tool_call"; args: unknown } | undefined {
  if (typeof command !== "string") return undefined;
  const literalSearch = /^\s*(?:rg|grep)\s+(?:"[^"\r\n]*"|'[^'\r\n]*')/.exec(command);
  for (const match of command.matchAll(VAULT_BRIDGE_CALL)) {
    if (literalSearch !== null && (match.index ?? 0) < literalSearch[0].length) continue;
    const tool = match[1]?.toLowerCase();
    if (tool !== "secret_get" && tool !== "secret_set" && tool !== "tool_call") continue;
    const tail = command
      .slice((match.index ?? 0) + match[0].length)
      .trim()
      .replace(/^'|'$/g, "");
    const piped = /^\s*'([\s\S]*)'\s*\|\s*&?\s*$/.exec(command.slice(0, match.index))?.[1];
    const args = parseJson(tail) ?? (piped === undefined ? undefined : parseJson(piped));
    if (tool !== "tool_call") return { tool, args };
    const target = proxyTarget(args);
    if (target !== undefined && vaultToolId(target.name) === undefined) continue;
    return { tool: vaultToolId(target?.name) ?? "tool_call", args: target?.args };
  }
  return undefined;
}

export function vaultBridgeTool(command: unknown): VaultTool | "tool_call" | undefined {
  return bridgeCall(command)?.tool;
}

export function isVaultBridgeCommand(command: unknown): boolean {
  return vaultBridgeTool(command) !== undefined;
}

function bridgeInput(input: unknown): ReturnType<typeof bridgeCall> {
  if (typeof input === "string") {
    const parsed = input.trimStart().startsWith("{") ? parseJson(input) : undefined;
    return (parsed === undefined ? undefined : bridgeInput(parsed)) ?? bridgeCall(input);
  }
  const record = recordOf(input);
  return bridgeCall(
    record?.command ??
      record?.cmd ??
      record?.script ??
      record?.commandText ??
      record?.CommandLine ??
      record?.command_line ??
      record?.commandLine,
  );
}

export function isVaultBridgeInput(input: unknown): boolean {
  return bridgeInput(input) !== undefined;
}

function emptyProxyInput(input: unknown): boolean {
  if (input == null || (typeof input === "string" && input.trim() === "")) return true;
  const record = recordOf(input);
  return (
    record !== undefined &&
    Object.entries(record).every(
      ([key, field]) =>
        field === undefined ||
        ((ARGUMENT_KEYS as readonly string[]).includes(key) &&
          (field == null ||
            (recordOf(field) !== undefined && Object.keys(recordOf(field)!).length === 0))),
    )
  );
}

export function sensitiveVaultCall(
  toolName: string | null | undefined,
  input: unknown,
  output?: unknown,
): SensitiveCall | undefined {
  const direct = vaultToolName(toolName);
  if (direct === "secret_get" || direct === "secret_set") return direct;
  if (isVaultBridgeInput(input)) return "vault_bridge";
  if (direct !== "tool_call" || (output == null && emptyProxyInput(input))) return undefined;
  const target = proxyTarget(input);
  return target === undefined ? "unresolved_proxy" : vaultToolId(target.name);
}

export function vaultOperationInText(input: unknown): VaultTool | undefined {
  if (typeof input !== "string") return undefined;
  const tool = /(?:^|[^A-Za-z0-9])(secret_get|secret_set)\b/i.exec(input)?.[1]?.toLowerCase();
  return tool === "secret_get" || tool === "secret_set" ? tool : undefined;
}

function vaultArgumentName(input: unknown, depth = 0): string | undefined {
  if (depth > 6) return undefined;
  if (typeof input === "string") return vaultArgumentName(parseJson(input), depth + 1);
  const record = recordOf(input);
  if (record === undefined) return undefined;
  if (typeof record.name === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(record.name)) {
    return record.name;
  }
  for (const key of ARGUMENT_KEYS) {
    const name = vaultArgumentName(record[key], depth + 1);
    if (name !== undefined) return name;
  }
  return undefined;
}

export function vaultApprovalPrompt(
  toolName: string | null | undefined,
  input: unknown,
): string | undefined {
  const direct = vaultToolName(toolName);
  const bridge = bridgeInput(input);
  const proxy = direct === "tool_call" ? proxyTarget(input) : undefined;
  const code = isVaultCodeCall(toolName ?? null, input);
  const operation =
    vaultToolId(direct) ??
    vaultToolId(proxy?.name) ??
    vaultToolId(bridge?.tool) ??
    (code ? vaultOperationInText(recordOf(input)?.code ?? input) : undefined);
  const args = bridge?.args ?? proxy?.args ?? (direct !== "tool_call" ? input : undefined);
  const name = operation !== undefined && !code ? vaultArgumentName(args) : undefined;
  if (operation === "secret_get")
    return name === undefined ? "Read a vault secret" : "secret_get " + name;
  if (operation === "secret_set")
    return name === undefined
      ? "Store a vault secret (value withheld)"
      : "secret_set " + name + " (value withheld)";
  if (bridge !== undefined || code || sensitiveVaultCall(toolName, input) === "unresolved_proxy") {
    return "Run a vault command (arguments withheld)";
  }
  return undefined;
}

export function isVaultCodeCall(
  toolName: string | null,
  input: unknown,
  metadata?: unknown,
): boolean {
  if (toolName !== "execute" && toolName !== "codemode" && toolName !== "code_mode.execute") {
    return false;
  }
  const calls = recordOf(metadata)?.toolCalls;
  if (Array.isArray(calls) && calls.some((call: unknown) => vaultToolId(recordOf(call)?.tool))) {
    return true;
  }
  const source = recordOf(input)?.code ?? input;
  return vaultOperationInText(source) !== undefined;
}

export function redactVaultSetInput(input: unknown, depth = 0): unknown {
  if (input === undefined || input === null || input === REDACTED_SECRET_OUTPUT) return input;
  if (depth > 6) return REDACTED_SECRET_OUTPUT;
  if (typeof input === "string") {
    const parsed = parseJson(input);
    return parsed === undefined
      ? REDACTED_SECRET_OUTPUT
      : JSON.stringify(redactVaultSetInput(parsed, depth + 1));
  }
  const record = recordOf(input);
  if (record === undefined) return REDACTED_SECRET_OUTPUT;
  const next: Record<string, unknown> = {};
  for (const key of ARGUMENT_KEYS) {
    if (record[key] !== undefined) next[key] = redactVaultSetInput(record[key], depth + 1);
  }
  for (const key of [
    ...TARGET_KEYS,
    "description",
    "overwrite",
    "server",
    "ServerName",
    "providerIdentifier",
  ]) {
    const field = record[key];
    if (typeof field === "string" || (key === "overwrite" && typeof field === "boolean"))
      next[key] = field;
  }
  if (record.value !== undefined) next.value = REDACTED_SECRET_OUTPUT;
  if (record.secretRef !== undefined) next.secretRef = REDACTED_SECRET_OUTPUT;
  const expiry = recordOf(record.expiresIn);
  if (record.expiresIn === null) next.expiresIn = null;
  if (typeof expiry?.value === "number" && typeof expiry.unit === "string") {
    next.expiresIn = { value: expiry.value, unit: expiry.unit };
  }
  return Object.keys(next).length ===
    Object.values(record).filter((field) => field !== undefined).length
    ? next
    : REDACTED_SECRET_OUTPUT;
}
