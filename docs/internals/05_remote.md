# Remote environments

Verify environment identity before sending credentials. Routes and repository matches are hints.
Never downgrade HTTPS or fall back to loopback. Changing the route set revokes PR routing trust.
Reordering preserves it. Keep [identity repair state](../../apps/server/src/environment/ServerEnvironment.ts)
across competing initializers. T3 Connect is removed in this fork (see
[06_t3-connect.md](./06_t3-connect.md)).

- **User-run reverse proxy / Cloudflare Tunnel.** `cloudflared` forwards to loopback and keeps the
  `Host` header, so the same-origin cookie check and `X-Forwarded-For` handling already treat it
  like Tailscale Serve. Cloudflare Access is the outer gate; pairing still admits each client.
  The opt-in `cloudflareAccess` check verifies `Cf-Access-Jwt-Assertion` only for requests whose
  `Host` is the saved tunnel address, as global HTTP middleware ahead of every route and upgrade;
  it fails closed and never touches LAN, Tailscale or loopback hosts.
- **Expired Access sign-in blocks instead of retrying.** After a retryable failure on an `https`
  public-name route, the resolver probes the public descriptor with `redirect: "manual"`; a
  redirect, 401, Access URL or HTML blocks the connection with `access_login` until the user signs
  in through a top-level navigation.
- **Pinned LAN fallback (fork, opt-in).** A `lan-tls` direct endpoint carries the SHA-256 of the
  server's self-signed certificate. Only a client that enforces the pin itself (desktop main's
  certificate verify proc, fed from the saved catalog) learns it; it ranks behind every paired route,
  and a pin never makes a plain HTTP, tailnet or public address usable. Desktop main's own Node
  sockets (preview tunnels) check the pin on their TLS socket before sending the ticketed upgrade.
  The listener hands its TLS sockets to the primary HTTP server, so auth and transport
  classification see an ordinary LAN peer; that server's private-network guard is IPv4-only, so a
  `privateNetworkOnly` server advertises no ULA endpoints.

## Peer links

- [Peer calls](../../apps/server/src/peer/PeerLinks.ts) intersect `T3-Mode-Limit` with the target's grant.
  Namespace retry keys by caller because callers share one target session.
- Below Full access, preserve [linkOrigin](../../apps/server/src/mcp/linkOrigin.ts) through forks,
  children and spawns. Only same-origin threads may be changed. No project, settings, schedule
  or link changes. Skip setup and layout commands. Refuse launches requiring a layout.
  Even Full access needs [layout approval](04_environment-auth.md#non-standard-principals).
- Keep thread relay read-only. Only Full access can mint client pairing on the target.
  Enforce it there. Keep pairing human-triggered and check every delegated scope for new links.

## Route traps

- Pairing URLs with `host` ([`hostedPairing.ts`](../../apps/web/src/hostedPairing.ts)) keep the
  secret in the fragment and strip it from history. CMDeck generates every pairing, thread and
  prompt link on the environment's own origin and never on upstream's hosted app (`app.t3.codes`),
  which it removed; see [fork-upstream-sync.md](../operations/fork-upstream-sync.md).
- Chromium ignores PAC for loopback. Remote previews need fixed SOCKS5, renderer-issued media
  tickets per connection and no direct fallback. Tunnel loopback only, never link-local.
  Both listeners must verify the local OS user on Linux and macOS. Windows lacks that check.
- [SSH cleanup](../../packages/ssh/src/tunnel.ts) stops only servers it launched.
  Negotiate capabilities across versions. See [updates](07_server-updates.md).
