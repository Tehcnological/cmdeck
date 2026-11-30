// Pi has no native installer; this is the command its own status check names. `npm.cmd`, because
// PowerShell's default execution policy refuses the `npm.ps1` shim that a bare `npm` resolves to.
export const FORK_AGENT_INSTALL_COMMANDS = {
  pi: {
    windows: "npm.cmd install -g --ignore-scripts @earendil-works/pi-coding-agent",
    posix: "npm install -g --ignore-scripts @earendil-works/pi-coding-agent",
  },
} as const;

/**
 * Installing is per CLI, so instances of one agent that wait on it (a local-model link adds one)
 * share a row, the first in the given order: by name, the default instance's plain name comes first.
 */
export function oneRowPerAgentAwaitingInstall<Provider extends { readonly driver: string }>(
  providers: ReadonlyArray<Provider>,
  stateOf: (provider: Provider) => string,
): Provider[] {
  const seen = new Set<string>();
  return providers.filter((provider) => {
    if (stateOf(provider) !== "install") return true;
    if (seen.has(provider.driver)) return false;
    seen.add(provider.driver);
    return true;
  });
}
