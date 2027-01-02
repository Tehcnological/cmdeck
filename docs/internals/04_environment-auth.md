# Environment authentication

[The environment](../../SECURITY.md) owns authorization. Neither a [relay](06_t3-connect.md)
login nor a socket handshake authorizes an RPC. Check each method in
[RpcAuthorization](../../apps/server/src/auth/RpcAuthorization.ts).

## Scoped sessions and delegation

- Exchange can only narrow grants. Ignore retired scopes, reject empty results before consuming
  a link and never expand stored grants on upgrade. Preserve legacy scopes alongside exact permissions.
- Issuing credentials requires `access:write` **and every delegated scope**, including remote MCP
  tokens and guest reads. Revocation and device approval (Connect or direct pairing) need only
  `access:write`. Execution scopes already confer OS-user authority. Return raw credentials only
  on creation.
- **Direct pairing approval reuses the Connect wire state.** With `requireConnectDeviceApproval`
  on, redeeming a direct pairing link answers `connect_approval_pending` (403) and leaves the link
  unspent, so upstream clients, including the official mobile app this fork cannot change, show
  "waiting for approval" and pair when they retry the same link after approval. Do not add a new
  response or a scopeless session for this; older clients would not recover from either. The
  request and approval live in the fork's `auth_pairing_requests` table
  ([`PairingGrantStore`](../../apps/server/src/auth/PairingGrantStore.ts)).
- Device keys group listings across environments but prove nothing about another host.
  Revoke only on confirmed hosts, covering all sessions bound to that key there.
- Invalid DPoP proofs never fall back to bearer. Keep RPC tickets proof-bound. Never put
  long-lived credentials in URLs. Only send upgrade headers on verified direct routes when
  pending connections can be cancelled on network change. Start ticket fallback concurrently
  until [headers have worked at that address](../../packages/client-runtime/src/connection/headerAddressStore.ts).
  A later ticket request must check a plain HTTP address again first. Only the connect that made
  a check may rely on it, [before the check expires](../../packages/client-runtime/src/connection/driver.ts)
  (`ATTEMPT_CHECK_TTL_MS`) and on the same network.
  Plain pairings renew in place. CLI and Connect sessions cannot self-renew.
- Saving or using a secret reference requires `providers:manage` in addition to the method grant.
  Hide the picker without it. Plain typed answers need only the method grant.
- Saving project scripts requires both `settings:write` and
  `orchestration:operate` on every path.
- **Check scripts are the only scheduled-task gate.** A check script an agent adds or changes does
  not run until a person approves it. Upstream's inline gate script would be a second, unapproved
  host command, so the server never runs one, refuses to save a new one, and leaves
  `scheduledTaskGateScripts` off. A task imported with one keeps it but skips its timed runs until
  someone removes it.
- **Settings that loosen limits need `access:write`.** A setting that opens network access,
  loosens agent limits or approval rules, or chooses where prompts go also needs `access:write`, so
  a grant narrowed to `settings:write` can't change it. Every CMDeck setting's scope is chosen in
  `CMDECK_SETTING_SCOPE` ([settings.ts](../../packages/contracts/src/fork/settings.ts)), which is
  exhaustive. RPCs that grant a decision consent, and setting or clearing a thread's
  `subagent-cap:` tag, need `access:write` for the same reason. This guards the RPC path only: a
  full-access agent acts as the user (CLI, `settings.json`) and is not bounded by it (`SECURITY.md`).

## Non-standard principals

- [Guest shares](../../apps/server/src/guest/GuestShareService.ts) never authorize sessions, RPC,
  sockets or MCP. Require the active share and a hostname still served by Connect.
  Closing, replacing or archiving invalidates every token.
- [Outside MCP](../../apps/server/src/auth/McpOAuth.ts) uses PKCE and stateless registration.
  Reject this audience outside `/mcp` except dedicated [peer routes](05_remote.md#peer-links).
  Declare [tool access](../../apps/server/src/mcp/McpToolAccess.ts) and enforce thread-only access
  in handlers. Workflows choose their own modes, so mutations and webhook paths require the
  highest mode allowed here. Narrower callers may read runs.
- **Remote MCP tokens are not sessions.** [`RemoteMcpTokens`](../../apps/server/src/auth/RemoteMcpTokens.ts)
  keeps SHA-256 hashes of user-created `/mcp` bearer tokens in the secret store. Settings and the
  CLI share that store, so the CLI can revoke a token while the server is stopped. The `/mcp`
  authenticator checks a short-lived snapshot while the `remoteMcpEnabled` setting is on, read per
  request; `T3CODE_REMOTE_MCP`, when set, overrides it either way. Open requests end when the
  token is revoked or the feature turns off.
  Token clients lack a session row and cannot own webhook subscriptions.
- Local MCP credentials belong to one current provider session. Worktrees share discovery files.
  Never write credentials, arguments or environment settings there.
- [Layout commands](../../apps/server/src/workspace/TaskFolders.ts) require human approval of
  exact text per project via a `terminal:operate` client. Recheck caller, policy, file and approval
  after waiting. Never run cleanup for a refused creation. Below Full access, agents get neither
  layout nor setup scripts. Missing threads and modes above the administrative ceiling fail closed.
- Below Full access keep Git hooks disabled throughout PR creation except for a human-approved
  push. Cover configured and file hooks, including known shim inputs. Recheck the digest immediately
  before push. Ask again on changes and fail on unreadable inputs. Isolate approved launchers outside
  checkouts and verify executability where supported. Approval covers named inputs only.
- [Elicitation](../../apps/server/src/mcp/McpClientInput.ts) can restart a sessionless tool.
  Consume the reply before side effects. Decline or cancellation always stops the push.
  Where the app asks the person, require their recorded one-use answer for that exact request
  and state. Never accept an adapter's substitute. Without elicitation keep hooks off.
- **A project's Claude Code settings run commands only once a person trusts the project.** Claude
  Code runs what a folder's configuration names without showing a request: hooks, helper commands
  (`apiKeyHelper`, `proxyAuthHelper`, `awsAuthRefresh`, `awsCredentialExport`, `gcpAuthRefresh`,
  `otelHeadersHelper`), the servers in `.mcp.json`, and `env`, which can name a script every shell
  runs (`BASH_ENV`). [`ClaudeProjectTrust`](../../apps/server/src/provider/ClaudeProjectTrust.ts)
  and [`fork/claudeProjectTrust`](../../apps/server/src/fork/claudeProjectTrust/TrustedSettings.ts)
  gate these at every session the Claude adapter opens. In CMDeck, Full access gets no pass (because
  unattended runs are where nobody reviews what a pulled branch added), and trust holds only while
  a hash of the complete entries matches what the person reviewed (the client sends the hash back
  and the server refuses trust if the folder changed; non-JSON files count as needing trust).
  Untrusted folders naming any of those items get Claude Code's `projectConfigRoot` substitute
  under the state directory holding only deny/ask rules and links to the rest of `.claude` and
  project files (case-insensitive entry matching on Windows/macOS; empty `.git` beside substitutes;
  additional directories passed via `permissions.additionalDirectories` rather than `--add-dir`).
  Skills, slash commands and subagents (`.claude/skills`, `commands`, `agents`) follow the same
  hash-bound trust (issue #232), scanning non-ignored folders within the repository (failing closed
  on depth/count/time limits or symlinks escaping the repo root, skipping links inside ignored
  folders). Recording trust is a client RPC only, under the same lint rule as layout commands.
  Other providers' CLIs load repo skills outside any substituted folder and are not gated here.

### Desktop frontend selection

Only the [native picker](../../apps/desktop/src/window/DesktopFrontendPicker.ts) may grant bridge access
to a new source. Pin a canonical folder or origin plus worktree key. A port can change hands.
[Verify fresh proofs](../../apps/desktop/src/electron/FrontendServer.ts) for connections and assets.
Keep signing keys outside the served tree. The renderer may restore the bundled frontend.

### Reusable dev credential

The [dev token](../operations/00_development.md#reusable-dev-credential) grants admin access on
web dev servers only. Keep signing and revocation independent per host. Never fall back to it
after another credential fails.

## The environment is the filesystem boundary

`filesystem:read` covers the OS user's readable files. [Writes](../../apps/server/src/workspace/WorkspaceFileSystem.ts)
must stay under the workspace root after resolving symlinks.

[Signed assets](../../apps/server/src/assets/AssetAccess.ts) remain valid until expiry after revocation.
Recheck canonical file identity on serve. Only workspace HTML may load additional files beneath
its folder. Exclude hidden paths and links escaping the folder.

The same signed URLs also travel inside the RPC socket: `assets.read` streams the bytes a URL names
and `attachments.uploadChunk` fills an upload URL
([`AssetTransfer.ts`](../../apps/server/src/assets/AssetTransfer.ts)). CMDeck clients pinned to the
host's E2EE key use them instead of HTTP so a TLS-terminating hop never sees attachment bytes; the
signed URL stays the only grant, so add new asset kinds to `resolveAsset`, not to the RPCs. Under
`e2eeMode: "require"` the plain asset and upload routes refuse non-loopback requests. A thread
moved here over a peer link then sends its git bundle in chunks through the link's own `/mcp`
([`handoffTransfer`](../../apps/server/src/fork/handoffTransfer/HandoffTransfer.ts)), which
already carries the moved conversation. That is tailnet encryption, not this E2EE, so the tool
takes chunks only from a link that reaches the host over loopback or Tailscale: a TLS-terminating
tunnel or proxy would see the bytes.
