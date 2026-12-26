import { isProviderCheckPending } from "@t3tools/client-runtime/state/provider-instance-display";
import type { ExecutionEnvironmentPlatformOs } from "@t3tools/contracts/environment";
import type { ServerProvider } from "@t3tools/contracts/server";
import { ClaudeSettings, CodexSettings, type ServerSettings } from "@t3tools/contracts/settings";
import {
  type VendorCliInstallDriver,
  vendorCliInstallCommand,
} from "@t3tools/shared/vendorCliInstall";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { FORK_AGENT_INSTALL_COMMANDS } from "../fork/agentInstall.logic";

const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);
const decodeCodexSettings = Schema.decodeUnknownOption(CodexSettings);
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
  if (isProviderCheckPending(provider)) return "checking";
  if (!provider.installed) return "install";
  if (provider.auth.status === "unauthenticated") return "signIn";
  if (provider.status === "ready") return "ready";
  return "attention";
}

const vendorInstallCommands = (driver: VendorCliInstallDriver) => ({
  windows: vendorCliInstallCommand(driver, "windows"),
  posix: vendorCliInstallCommand(driver, "linux"),
});

// Install where provider maintenance recognizes the agent's binary. Windows commands run in PowerShell.
const NATIVE_INSTALL_COMMANDS = {
  claudeAgent: vendorInstallCommands("claudeAgent"),
  codex: vendorInstallCommands("codex"),
  ...FORK_AGENT_INSTALL_COMMANDS,
} as const;

export type InstallableAgentDriver = keyof typeof NATIVE_INSTALL_COMMANDS;
export const isInstallableAgentDriver = (driver: string): driver is InstallableAgentDriver =>
  Object.hasOwn(NATIVE_INSTALL_COMMANDS, driver);

export function resolveOnboardingProviderInstallCommand(
  driver: InstallableAgentDriver,
  platform: ExecutionEnvironmentPlatformOs,
): string {
  const commands = NATIVE_INSTALL_COMMANDS[driver];
  return platform === "windows" ? commands.windows : commands.posix;
}

/** The terminal sign-in command for Claude Code and Codex; other agents have none. */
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

  return null;
}
