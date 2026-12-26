# Environment authentication

The environment issues its own sessions and enforces their capabilities. Cloud identity and relay
credentials belong to a separate trust boundary, described in [T3 Connect](./06_t3-connect.md). A relay
token is never an environment login. See [SECURITY.md](../../SECURITY.md) for the overall threat
model.

## Scoped sessions and delegation

- **Narrowing only.** Pairing delegates a set of scopes. Exchanging a bootstrap credential can
  narrow a grant, never widen it. Client labels and device metadata have no authorization role.
- **`access:write` hands out what the session holds and revokes anything.** Every route that
  returns a credential to the caller requires `access:write` and every scope that credential
  carries: a pairing link, an MCP sign-in approval, a remote MCP token, a link code from a linked
  environment, and a guest link (which reads a thread). Revoking is not capped by the caller's scopes. Admitting a
  T3 Connect device, or a device waiting on a direct pairing link, is not delegation: the approver
  receives no credential. See [T3 Connect](./06_t3-connect.md).
- **Direct pairing approval reuses the Connect wire state.** With `requireConnectDeviceApproval`
  on, redeeming a direct pairing link answers `connect_approval_pending` (403) and leaves the link
  unspent, so upstream clients, including the official mobile app this fork cannot change, show
  "waiting for approval" and pair when they retry the same link after approval. Do not add a new
  response or a scopeless session for this; older clients would not recover from either. The
  request and approval live in the fork's `auth_pairing_requests` table
  ([`PairingGrantStore`](../../apps/server/src/auth/PairingGrantStore.ts)).
- **Why the default grant includes management scopes.** `terminal:operate` and
  `orchestration:operate` already grant OS-user execution (which can invoke `t3 auth session issue`),
  so withholding access or relay management from the default grant would not be a real boundary.
  Narrower clients receive explicit scopes.
- **No recoverable secrets in read models.** Only the creation response returns a raw pairing
  credential; access listings expose metadata only.
- **A device key groups, it does not prove.** Access listings name the key a session is bound to
  (a hash of its public half), so a client can show one device's sessions on several environments
  together. Each environment reports its own keys and could name one that never connected to it.
  Clients therefore use a shared key only to group rows: a revoke goes to the environments the
  user confirmed by name and to no other. Revoking a session bound to a key ends every session of
  that key on that environment; one without a key ends alone.
- **DPoP binding.** Browser cookies, bearer tokens, and DPoP tokens share the scoped session model.
  DPoP binds tokens to a client proof key; an invalid proof must fail rather than fall back to
  bearer auth. Plain paired DPoP sessions renew in place so live sockets and Sharing & access rows
  stay stable; T3 Connect and CLI sessions never self-renew so revoking/unlinking cuts them off.
  The desktop app holds the host's local bootstrap secret and replaces an expiring or revoked local
  session automatically.
- **WebSocket tickets and per-RPC authorization.** Bearer and DPoP clients mint short-lived tickets
  over authenticated HTTP so long-lived tokens never appear in socket URLs. DPoP RPC tickets stay
  proof-key bound at upgrade. A successful handshake grants no extra authority: every RPC declares
  and checks its required scope in [`RpcAuthorization.ts`](../../apps/server/src/auth/RpcAuthorization.ts).
- **Secret references need `providers:manage`.** A request that names a secret for the server to
  read needs `providers:manage` on top of its method's scope, whether the reference is saved in
  settings or used once, as in a secret request answered with a reference. Typed values need only
  the method's scope. Clients hide the secret provider picker from sessions without it.
- **Project scripts need `orchestration:operate`.** The host runs a saved project script itself,
  on worktree creation and on settle, so saving one needs `orchestration:operate` on top of
  `settings:write`, whether it arrives in a settings patch or a project update.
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
  `subagent-cap:` tag, need `access:write` for the same reason. This
  guards the RPC path only: a full-access agent acts as the user (CLI, `settings.json`) and is not
  bounded by it (`SECURITY.md`).
- **Backward-compatible scope evolution.** Token exchange intersects requested scopes with the
  pairing grant, dropping retired/unknown names and failing before consuming a link if none remain.
  Stored grants are never expanded when scopes split. Auth responses preserve legacy `scopes`
  alongside exact `permissions` so older clients and servers stay compatible.

## Non-standard principals

- **Guest links are not sessions.** [GuestShareService](../../apps/server/src/guest/GuestShareService.ts)
  issues HMAC tokens bound to one share in the thread projection—never `SessionStore` rows—so no
  RPC, WebSocket, or MCP route can accept one. Closing, replacing, or archiving the share revokes
  every token. Guest routes also require T3 Connect to still serve the link's hostname (never rely
  on the request `Host` header alone).
- **MCP clients (`mcp-client`) are a separate audience.** Outside agents authenticate on `/mcp` via
  PKCE OAuth ([McpOAuth](../../apps/server/src/auth/McpOAuth.ts)), with stateless client
  registration so unauthenticated callers cannot grow server state. Users grant read-only access or
  a runtime-mode ceiling rather than raw scopes. Every non-`/mcp` HTTP and WebSocket route rejects
  `mcp-client` sessions (except the read-only thread relay and client-pairing routes restricted to
  [peer links](./05_remote.md#peer-links)). Every MCP tool must statically declare its access level in
  [`McpToolAccess.ts`](../../apps/server/src/mcp/McpToolAccess.ts), and thread-only tools must still
  refuse outside callers in handlers—hiding from tool listings is only discovery. A workflow run
  picks its own modes, so only a caller at the broadest mode a thread may run in here (full access,
  or an administrator's ceiling below it) can start or change runs, change what workflows store, or
  read webhook paths. Narrower callers can still read runs.
- **Remote MCP tokens are not sessions.** [`RemoteMcpTokens`](../../apps/server/src/auth/RemoteMcpTokens.ts)
  keeps SHA-256 hashes of user-created `/mcp` bearer tokens in the secret store. Settings and the
  CLI share that store, so the CLI can revoke a token while the server is stopped. The `/mcp`
  authenticator checks a short-lived snapshot while the `remoteMcpEnabled` setting is on, read per
  request; `T3CODE_REMOTE_MCP`, when set, overrides it either way. Open requests end when the
  token is revoked or the feature turns off.
  Token clients lack a session row and cannot own webhook subscriptions.
- **Local MCP commands belong to one provider session.** Only its current credential can use its
  gateway routes. Worktrees of the same project share discovery replies on disk. Keep credentials,
  command arguments and environment settings out of those files.
- **A project's worktree layout commands run only as a person approved them.** The commands come
  from the project folder's `t3.json` and run as the server's OS user, so each runs only after a
  client session holding `terminal:operate` approved its exact text for that project.
  [`TaskFolders`](../../apps/server/src/workspace/TaskFolders.ts) is the only place they run and
  checks the approval, managed policy, and who asked at every run. Recording an approval is a
  client RPC only: `t3code/no-layout-command-approval-writes` keeps the write side out of every
  other module, MCP tools included. For an agent's own worktree request, a thread below Full access
  gets neither these commands nor the project's setup script, approved or not. The asking thread's
  modes are read when each is about to run, a thread recorded above the administrator's
  `maxRuntimeMode` is not in Full access, and neither is an asking thread that can no longer be
  read. A command that waited for another one's turn is checked again, who asked, file and
  approval, before it starts; one refused then ran nothing, so the project's `remove` does not run
  for it either.
- **A repository's push hooks run for an agent below Full access only as a person approved
  them.** `pull_request_create` pushes as the server's OS user, and Git would run the checkout's
  `pre-push` and `reference-transaction` hooks, which the agent may have written. By the rule
  above for who is in Full access, a thread below it gets every Git command of that call with
  hooks off (`GitVcsDriver.RepositoryHooks`), except the push itself once a person approved the
  hooks by a digest of their contents. Hooks are the files in the hooks directory and the ones
  Git's configuration defines (`hook.<name>.command` with `hook.<name>.event`, which Git 2.54 and
  later run, read from every configuration file Git reads and whatever those include). Off means
  `-c core.hooksPath=/dev/null` on the command line, which every supported Git honors, and
  `hook.<name>.enabled=false` for each configured hook. The driver reads the hooks again as its
  last step before starting that push. If they are not the approved ones, nothing is pushed and
  the person is asked about the hooks as they are now; if none is left to run, the push goes ahead
  with hooks off and no request. A hook file or a setting that cannot be read (anything but a
  missing file) fails the push: unknown never counts as no hook.
  The approved push gets a hooks directory of its own for as long as it runs, made under
  `push-hooks` in the server's state directory (outside every checkout, and not the system temp
  directory), holding one launcher per approved hook that starts the hook by its own path (so
  husky's `$0`-relative lookups still work); a file that appears among the repository's hooks
  during the push is not run, and every configured hook but the approved ones is disabled. Git
  skips a hook file it may not execute and pushes without it, so before Git starts the driver
  writes one more script there the same way and runs it. Unless that script ran and exited 0
  (the directory is on a `noexec` mount, the run was refused, or it did not end in time), nothing
  is pushed and the tool says the hooks could not be started. That is checked for the launchers
  only: a hook the launcher cannot start in turn fails the push in Git, as any failing hook does.
  Windows has no such permission and is not checked. The digest covers what it names and no more: each configured
  hook's name, command and the points of the push that start it, each hook file Git starts and, where that file is the shim husky 9
  and Vite+ install (`. "$(dirname "$0")/h"`), the runner `h` beside it and the script of the
  hook's name one directory up, such as `.husky/pre-push`. A named file edited after that last
  read and before Git starts it runs as edited, as does a configured hook added in that time.
  Only hooks are limited: other programs Git's configuration can name for a push, such as
  `core.sshCommand`, a credential helper or a remote helper, run as configured.
  The tool asks by MCP elicitation
  ([`McpClientInput`](../../apps/server/src/mcp/McpClientInput.ts)): a sessionless client is
  answered with the request and calls the tool again with the reply, so a handler that asks must
  be safe to run from the start twice. It reads that reply before any push
  (`McpClientInput.answered`): a decline pushes nothing, whatever the hooks are by then. A call
  asks at most three times; the request's state carries the count, so it holds across a
  sessionless client's calls. A client that cannot be asked gets the push with hooks off.
  The Claude and Codex adapters never answer a request T3 Code's own tool made, whatever the
  turn's runtime mode and whatever was allowed for the session: it always reaches the person.
  In those threads the approval is the person's answer in the app, not the client's reply. The
  request is kept with the thread's MCP session under an id of its own and the state it was
  asked for; the adapter, which receives the person's pending-request response, leaves the
  answer with the thread's requests that ask that message; and the tool pushes only when the
  request the reply names (by the id in its state) holds an approval for that state. That reads
  the request once and ends it. A reply of "accept" for a request the person did not approve,
  or one that is gone because the server restarted or the thread's session was replaced, pushes
  nothing: the tool fails saying T3 Code has no approval from the person, and the next call
  asks again. A decline or cancel in the reply pushes nothing whatever the app recorded.
  For a client T3 Code shows no request for (an outside MCP client that declared elicitation,
  or a provider whose adapter does not pass on the person's answer), the client's reply is all
  there is and is taken as the person's answer.
  What those files go on to run, such as a package script or a file they source, is not part of
  the digest, so an approval is for the named files and not for everything the push executes.
- **A project's Claude Code settings run commands only once a person trusts the project, or in
  Full access.** Claude Code runs what a folder's configuration names without showing a request:
  hooks, helper commands (`apiKeyHelper`, `proxyAuthHelper`, `awsAuthRefresh`,
  `awsCredentialExport`, `gcpAuthRefresh`, `otelHeadersHelper`), the servers in `.mcp.json`, and
  `env`, which can name a script every shell runs (`BASH_ENV`). Claude Code's own answer is a
  trust question once per folder, which an SDK session never shows, so
  [`ClaudeProjectTrust`](../../apps/server/src/provider/ClaudeProjectTrust.ts) keeps that answer
  per project and decides at every session the Claude adapter opens. A trusted project, and any
  thread in Full access by the same test the layout commands use, opens on its folder as it is.
  Trust is for the project, not for the content of its files: nothing is asked again when they
  change, as in Claude Code. CMDeck differs on both points
  ([`fork/claudeProjectTrust`](../../apps/server/src/fork/claudeProjectTrust/TrustedSettings.ts)):
  Full access gets no pass, because unattended runs (scheduled tasks, bots, delegated threads) are
  where nobody reviews what a pulled branch added, and trust holds only while a hash of the four
  items matches the one recorded with it. The hash covers the complete entries as the files hold
  them (a server's `env` and headers too), not the list shown, and is the one the person reviewed:
  the client sends it back and the server refuses trust when the folder no longer matches. A file
  that is there but not JSON, even read leniently as Claude Code does, counts as something to trust. Otherwise, when the folder names any of the four, the session gets
  Claude Code's `projectConfigRoot`: a folder under the state directory, made anew at each start
  and removed when the provider session closes, that holds only the deny and ask rules and links
  to the rest of `.claude` and to the project's files. A folder that names none of the four is opened as it is
  whether trusted or not, because the substitute folder is also where the user's own hooks run;
  such a session follows its settings files as Claude Code does, so what they gain while it runs
  applies to it. The SDK has no narrower switch: `disableAllHooks` and `allowManagedHooksOnly`
  also stop the user's hooks, and leaving the project sources out drops `CLAUDE.md`. Claude Code
  started in a folder outside a thread's session, to list its slash commands or to generate a
  commit message, pull request text or a branch name, has no permission mode of its own: it is
  keyed on trust and the managed policy only, never on Full access, and reads such a folder
  unless the project is trusted. Where the caller names no project, the folder is matched against
  project folders and thread worktrees, and a folder of no project is not trusted. Recording
  trust is a client RPC only, under the same lint rule as the layout commands. Skills, slash
  commands and subagents (`.claude/skills`, `commands`, `agents`) follow trust too (issue #232):
  their frontmatter can pre-approve tools and add hooks. Claude Code loads them from the session's
  folder and each parent up to the repository root, from every `--add-dir` folder, and from
  folders below the session's folder once the agent works in them, unless `git check-ignore` run
  in the session's folder ignores that folder, even if it ignores the `.claude` inside (in trusted
  sessions too). That check skips a nested repository's own rules and fails, so ignores nothing,
  inside a submodule or below a link. So every folder below that this check does not ignore is
  checked for a `.claude` on disk, through links that stay inside the repository; a folder whose
  link leads out counts as one that cannot be trusted. With `core.ignorecase` off where names
  ignore case, nothing counts as ignored. Only the session's folder is probed for that, so a
  folder below it that alone ignores case (an ext4 casefold folder, a Windows folder set
  case-insensitive on its own) can hold an ignored folder the scan skips but Claude Code loads
  when the agent reaches it under another case; no clone or checkout makes such a folder. Past a few levels or a few dozen repositories, too many
  folders or entries in one, or the time cap, the scan fails closed. The scan runs when trust is
  read and when a session starts, so what appears below later (an install into a submodule, a
  branch switched mid-session) loads in a trusted session without being fingerprinted. Links
  inside an ignored folder are not followed either (a decision: following pnpm's `node_modules`
  links would leave most such projects untrustable), though Claude Code loads through them. So
  each entry counts as one to trust, its hash covers every file it holds as read through links (the
  bytes Claude Code would load), the substitute leaves the folders out, and an entry too large,
  deep or slow to hash, or with a link out of the repository root (resolved part by part, never
  opened, so a UNC link contacts no host), gets a fresh hash on every read so it can never be
  trusted. File hashes are cached by path, size, mtime, ctime and inode. Claude Code also searches the
  folders above the substitute up to a `.git`, so an empty `.git` sits beside the substitutes. The session's
  folder is never an `--add-dir` while the substitute is in use, and a thread's other folders are
  granted through `permissions.additionalDirectories` in the flag settings, which loads none of
  their `.claude` entries (checked against the real CLI).
  The substitute compares entry names case-insensitively, since on Windows and macOS a
  `Settings.JSON` or `.MCP.json` linked in is the file Claude Code reads. Other providers' CLIs
  load their repo skills themselves, outside any folder CMDeck substitutes, so they are not gated.
- **Peer-link client pairing.** Only a full-access peer link may mint a one-time client pairing on
  the linked environment (since full-access agents can already run `t3 auth pairing create`). The
  linked side enforces this itself, and the operation stays a human-triggered RPC/HTTP route rather
  than an MCP tool. The same route mints a code that links another environment at a chosen access
  level, and the linking side's RPC requires the caller to hold that level's scopes.

### Desktop frontend selection

The [native picker](../../apps/desktop/src/window/DesktopFrontendPicker.ts) authorizes code and future edits to run with the desktop bridge and the existing app origin. Keep this decision outside renderer IPC, synced settings, deep links and agent tools. The desktop preference pins a canonical build folder or a development server origin and worktree public key. A URL alone cannot establish which checkout now owns a port.

The [Vite plugin](../../apps/web/vite/desktopFrontend.ts) keeps its signing key outside the served tree. The [desktop proxy](../../apps/desktop/src/electron/FrontendServer.ts) verifies fresh proofs for the connection and assets before serving them on the desktop origin. Vite hot reload notifications use the normal WebSocket, so use a trusted network. After a disconnect, the desktop keeps the override and reconnects only to the same pinned key. Once it installs the new instance, new requests reject the old one; per-request challenges already stop replayed proofs. The renderer can check whether an override is active and restore the bundled frontend. Only the native picker can select a new source.

### Reusable dev credential

Web development servers can accept a fixed `T3CODE_DEV_AUTH_TOKEN` across worktrees and ports on one
hostname (see the [development runbook](../operations/00_development.md#reusable-dev-credential)). It
grants administrative access and is ignored by desktop and non-development servers.

Each environment hashes the value into its own database record and keeps independent SQLite state,
signing keys, and revocation state. Normal credentials always take precedence: a rejected normal
credential never falls back to the reusable dev credential.

## The environment is the filesystem boundary

Projects are organizational boundaries, not filesystem sandboxes. `filesystem:read` permits reading
any file the server's OS user can read (for example, artifacts an agent writes in a temp directory,
or a folder a worktree links in from outside it). Writes stay inside the workspace root, symlinks
included; see [`WorkspaceFileSystem.ts`](../../apps/server/src/workspace/WorkspaceFileSystem.ts).

Signed asset URLs are bearer credentials for a single canonical file, rechecked by device/inode
identity on serve ([`AssetAccess.ts`](../../apps/server/src/assets/AssetAccess.ts)). They never
grant access to sibling files, with one exception: the URL of an HTML page opened from a workspace
also serves the files that page loads (styles, scripts, images, media, fonts and other pages) from
the page's own folder and the folders below it. It serves no hidden file, and no file that a link
in that folder points to outside it. Because `filesystem:read` is checked only at mint time, an
issued URL remains valid until it expires even if the session or grant is revoked.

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
