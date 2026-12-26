// The sessions this process published for CLI commands (CliSignIn.layer), so Sharing & access can
// mark them. In memory on purpose: only the running backend's own publication counts.
import type { AuthSessionId } from "@t3tools/contracts/baseSchemas";

const published = new Set<AuthSessionId>();

export const add = (sessionId: AuthSessionId) => published.add(sessionId);

export const remove = (sessionId: AuthSessionId) => published.delete(sessionId);

/** Spread into an `AuthClientSession`: sets `publishedForCli` only on the published sessions. */
export const flag = (sessionId: AuthSessionId) =>
  published.has(sessionId) ? { publishedForCli: true } : {};
