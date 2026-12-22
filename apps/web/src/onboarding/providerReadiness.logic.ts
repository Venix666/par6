import {
  ClaudeSettings,
  CodexSettings,
  type ExecutionEnvironmentPlatformOs,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { CopilotSettings } from "@t3tools/provider-copilot/settings";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);
const decodeCodexSettings = Schema.decodeUnknownOption(CodexSettings);
const decodeCopilotSettings = Schema.decodeUnknownOption(CopilotSettings);
/** A hostname or URL that is safe to pass to `copilot login --host` without quoting. */
const SAFE_COPILOT_HOST_PATTERN = /^[A-Za-z0-9._:/-]+$/;
const SAFE_SHELL_BINARY_PATTERN = /^[A-Za-z0-9_./:\\-]+$/;

function quoteProviderBinary(
  binaryPath: string,
  fallback: string,
  platform: ExecutionEnvironmentPlatformOs,
): string {
  if (
    SAFE_SHELL_BINARY_PATTERN.test(binaryPath) &&
    (platform === "windows" || !binaryPath.includes("\\"))
  ) {
    return binaryPath;
  }
  if (platform === "windows") return `& '${binaryPath.replace(/['\u2018-\u201b]/g, "$&$&")}'`;
  if (platform === "darwin" || platform === "linux") {
    if (binaryPath.startsWith("~/") || binaryPath.startsWith("~\\")) {
      return `~/'${binaryPath.slice(2).replaceAll("'", `'"'"'`)}'`;
    }
    return `'${binaryPath.replaceAll("'", `'"'"'`)}'`;
  }
  return fallback;
}

export function getOnboardingProviderState(provider: ServerProvider | undefined) {
  if (provider === undefined) return "checking";
  if (!provider.enabled || provider.status === "disabled") return "disabled";
  if (!provider.installed && provider.status === "warning" && provider.auth.status === "unknown")
    return "checking";
  if (!provider.installed) return "install";
  if (provider.auth.status === "unauthenticated") return "signIn";
  if (provider.status === "ready") return "ready";
  return "attention";
}

// GitHub Copilot's CLI has no vendor install script; the others install from the server.
const NATIVE_INSTALL_COMMANDS = {
  copilot: {
    windows: "npm install -g @github/copilot",
    posix: "npm install -g @github/copilot",
  },
} as const;

export function resolveOnboardingProviderInstallCommand(
  driver: keyof typeof NATIVE_INSTALL_COMMANDS,
  platform: ExecutionEnvironmentPlatformOs,
): string {
  const commands = NATIVE_INSTALL_COMMANDS[driver];
  return platform === "windows" ? commands.windows : commands.posix;
}

/** The terminal sign-in command for Claude Code, Codex and GitHub Copilot; other agents have none. */
export function resolveOnboardingProviderLoginCommand(
  provider: ServerProvider,
  settings: ServerSettings,
  platform: ExecutionEnvironmentPlatformOs,
): string | null {
  const instance = settings.providerInstances[provider.instanceId];

  if (provider.driver === "claudeAgent") {
    const config = decodeClaudeSettings(instance?.config ?? {});
    const binaryPath = Option.isSome(config) ? config.value.binaryPath : "claude";
    return `${quoteProviderBinary(binaryPath, "claude", platform)} auth login`;
  }

  if (provider.driver === "codex") {
    const config = decodeCodexSettings(instance?.config ?? {});
    const binaryPath = Option.isSome(config) ? config.value.binaryPath : "codex";
    return `${quoteProviderBinary(binaryPath, "codex", platform)} login`;
  }

  if (provider.driver === "copilot") {
    const config = decodeCopilotSettings(instance?.config ?? {});
    const binaryPath = Option.isSome(config) ? config.value.binaryPath : "copilot";
    const host = Option.isSome(config) ? config.value.enterpriseUrl?.trim() : undefined;
    const hostArguments = host && SAFE_COPILOT_HOST_PATTERN.test(host) ? ` --host ${host}` : "";
    return `${quoteProviderBinary(binaryPath, "copilot", platform)} login${hostArguments}`;
  }

  return null;
}

/**
 * Copilot's sign-in cannot be read without opening a session, so a working CLI reports unknown
 * authentication. Onboarding offers sign-in there instead of claiming the provider is signed in.
 */
export function onboardingProviderOffersOptionalSignIn(
  provider: ServerProvider | undefined,
): boolean {
  return (
    provider?.driver === "copilot" &&
    provider.auth.status === "unknown" &&
    getOnboardingProviderState(provider) === "ready"
  );
}
