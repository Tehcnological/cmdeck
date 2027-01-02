# Remote access

Drive CMDeck from your phone, browser, or another desktop app while your agents run on a host computer or server. On the host, [install and sign in to an agent](./install.md#providers) and keep the computer awake. Install the [mobile app](./install.md#mobile-app) or open CMDeck on another desktop or browser.

## Choose how to reach the host

This build of CMDeck has no T3 Connect: it never contacts T3's hosted relay,
signs in to a T3 account, or runs a tunnel that T3 provides. Every client
connects straight to your host. Pick one of these:

- **[Tailscale](#tailscale-https) (recommended).** Works with the desktop app,
  browsers, and the official iPhone and Android apps. Traffic stays end-to-end
  encrypted inside your tailnet, and nothing is exposed to the internet.
- **[Your own Cloudflare Tunnel](./cloudflare-tunnel.md).** A public HTTPS
  hostname behind Cloudflare Access, for browsers anywhere. You run
  `cloudflared`; enter its address in **Settings → Sharing & access →
  Cloudflare Tunnel** so pairing links and webhook addresses use it, and
  **Check** it from there. The mobile apps cannot sign in to Access, so use
  Tailscale for phones.
- **[The local network](#pair-over-a-lan-or-private-network)** or
  **[SSH](#desktop-managed-ssh)** when the devices can already reach each other.

Whichever route you use, a device gets in only by pairing: someone on the host
creates a one-time pairing link or code, and the device redeems it. Revoke a
device at any time in **Settings → Sharing & access** on the host. Closing the
desktop app's last window stops its local server unless you turn on
[close to tray](./close-to-tray.md); use the
[background service](./background-service.md) for unattended access.

`t3 connect`, `t3 up --connect`, and the T3 Connect settings are gone; in their
place, **Settings → Sharing & access** has **Cloudflare Tunnel** for your own
tunnel's address and **[Remote MCP](./remote-mcp.md)** for MCP clients that use a
token. A host
that was linked to T3 Connect before is unlinked on its next start, its managed
tunnel is not started again, and sessions that came through T3 Connect are
revoked. Pair those devices again over one of the routes above.

### Name your environments

Environments use their machine's name. To rename one on every device, choose **Rename…** from its menu in **Settings → Environments** (on mobile, open it and tap its name; tap its icon to change that), run `t3 environment name "Big Box"` on the host, or set `"environmentName"` in its `userdata/settings.json`. Connected devices show the new name right away.

### Approve new devices

**Require approval for new devices** is on by default. A device that redeems a
pairing link, by scanning its QR code, opening its URL, or entering its code on
an outside agent's sign-in page, waits until someone approves it. Clients
already connected with access management show the request as a notification and
in **Settings → Sharing & access**, with the device's name, what it may do, and
when it asked. After you approve, pair the device again with the same link
within 10 minutes; until then the CMDeck and official T3 apps say the device is
waiting for approval on the host. **Deny** revokes the link, and so does
leaving a request unanswered for 10 minutes.

On a host without a desktop app, answer from its shell:

```bash
t3 auth pairing list-pending
t3 auth pairing approve <id>
t3 auth pairing deny <id>
```

These never wait: this machine's desktop app, sessions from
`t3 auth session issue`, the link `t3 serve` prints when it starts, app approval
and link codes created for an outside agent or linked environment, and
[remote MCP tokens](./remote-mcp.md). Turn the setting off to pair at once.
Create a fresh pairing link for each device, keep links private, and revoke
devices you no longer use.

`t3 auth connect-device list` and `t3 auth connect-device revoke <code>` still
show and revoke devices that were approved through T3 Connect earlier.

## Pair over a LAN or private network

No account required. Only use plain HTTP on a trusted network, and **keep pairing links and codes private**. On untrusted networks, turn off desktop **Network access** or [bind the background service to loopback](./background-service.md#local-network-access).

- **Desktop host**: Enable **Settings → Sharing & access → Network access** (restarts desktop; allow CMDeck through Windows Firewall on a trusted network if prompted) and create a one-time pairing link.
- **CLI host**: Run `t3 up --lan` (background service) or `t3 serve --lan` (foreground), then run `t3 pair` to generate a QR code / pairing URL (`t3code://pair` opens directly in the desktop app).
- **Direct mesh**: Besides the local network and Tailscale, the desktop app lists an address for each WireGuard or mesh VPN interface on the host (`wg*`, `tun*`, `tap*`, `nebula*`, ZeroTier `zt*`, and macOS `utun*`). On macOS, `utun` also names other VPN clients' tunnels, so pick the one that matches the other device's network. These are plain `http` addresses; only use them over a network you trust.
- **Browser**: Every pairing link opens your host's own web app at the address you picked (LAN, Tailscale IP, or Tailscale HTTPS). CMDeck never sends a device to T3's hosted app (`app.t3.codes`). Phone browsers need the Tailscale HTTPS address for clipboard and other secure-context features. For custom CAs on Android, install the CA certificate in Android security settings.
- **Session lifetime**: Paired devices stay signed in while active; sessions unused for 30 days must re-pair. For a lost link, [revoke it and any unknown sessions](#manage-or-revoke-access) before making another.

### Reach one machine several ways

A host can have multiple routes (LAN, Tailscale, VPN, a public URL such as your own Cloudflare Tunnel, or SSH). CMDeck automatically learns LAN and Tailscale routes when network access is enabled (so pairing once over Tailscale is enough to use the LAN at home), reconnects over the route that worked last, and moves to a higher-priority route once that one is connected so switching never interrupts your session. Reorder or add routes in **Settings → Environments** (**Add route**). Each paired route has its own session and may grant different permissions.

### Tailscale HTTPS

Join both devices to a tailnet with [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) enabled (on Linux, grant [operator permission](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission)).

- **Desktop**: Enable **Settings → Sharing & access → Tailscale HTTPS**. CMDeck restarts and keeps the switch on, retrying until Serve answers (the row explains if HTTPS certificates are off for the tailnet or another app holds the port). In WSL-only mode, sign in to Tailscale on Windows and keep WSL localhost forwarding enabled.
  It stays with the tailnet you turned it on for: on another one it pauses, and it comes back when you switch back. If you turned it on before CMDeck remembered the tailnet, the one in use when you first start the updated app counts. To use it on the other tailnet instead, turn it off and on there. The route on the first tailnet stays until you switch back and remove it with the command below.
- **CLI**: Run `t3 serve --tailscale-serve` or `t3 pair --tailscale` (use `--tailscale-serve-port` if 443 is taken; remove with `tailscale serve --https=443 --set-path=/ off`).
- **Phone**: Install Tailscale and join the same tailnet, then scan the QR code in the app's **Add environment**, or enter the `https://machine.tailnet.ts.net/` address and the pairing code.
- **Any browser on the tailnet**: Create a pairing link and pick **Tailscale HTTPS** ("Opens this machine's web app in a browser"). Scanning its QR code or opening the link loads `https://machine.tailnet.ts.net/pair` and signs that browser in.

### LAN fallback when Tailscale is off

A desktop app paired over Tailscale (plain or Tailscale HTTPS) can keep working when Tailscale is off but both machines are on the same local network.

1. On the host, turn on **Settings → General → LAN fallback → Allow LAN fallback**. It is off by default; while it is off the host opens nothing on the local network. Turning it on needs a session that may manage access. A [managed policy](./managed-policy.md) that leaves `remote` out of `clients` keeps it off whatever the setting says.
2. Connect the desktop app over Tailscale once. It learns a **LAN fallback** route in **Settings → Environments**, after the routes you paired.
3. When Tailscale stops answering, the desktop app switches to **LAN fallback**, and switches back once Tailscale answers again. The environment row shows the route in use ("via LAN fallback").

The fallback route is encrypted HTTPS with a certificate the host creates for itself. The desktop app learns that certificate's fingerprint over the Tailscale route and trusts only that certificate at those addresses, so no other machine on the network can stand in for the host. The host listens only on its private local addresses (`10.x`, `172.16.x` to `172.31.x`, `192.168.x`, and IPv6 `fc00::/7`) and closes connections from anywhere else. A host running as a [background service](./background-service.md) that listens on the local network (`T3CODE_LAN`) accepts IPv4 only, so it offers no IPv6 fallback addresses. When its addresses change, connected desktop apps learn the new ones. Previews and forwarded ports keep working over the fallback route.

Only the desktop app uses this route. Browsers and the mobile app cannot check a pinned certificate, so they keep the routes you paired.

### Balance new threads across machines

On web and desktop with 2+ connected machines, enable **Settings → Environments → Load balancing** (per client) to auto-select a host for new threads in shared projects. Set each machine to **Prefer**, **Normal**, **Less often**, or **Manual only**.

### Choose where new threads start

On web and desktop with 2+ machines, set **Settings → Threads → New threads → Default environment** (per device) to start new threads on that machine whenever their project is there too. While it is offline, new threads start on the current machine and the composer says so. Load balancing, when on, picks the machine instead.

## Desktop-managed SSH

Choose **Settings → Environments → Add environment → SSH** and enter a host or SSH alias (e.g. `user@example.com`). For Duo or 2FA on macOS/Linux enable SSH `ControlMaster` in `~/.ssh/config` and connect from a terminal first.

- On Linux x64/arm64 or Apple silicon macOS, the host downloads its runtime to `~/.cmdeck/runtime` using `curl` or `wget` and `tar`. Without internet, preinstall the exact `t3` / `cmdeck` version requested on the host's `PATH` or use a previously cached matching release. Check `ssh user@host 'sh -lc "t3 --version; command -v claude codex"'`.
- Opening the CMDeck desktop app on the host can replace an SSH-started server using the same CMDeck data folder and interrupt work (a newer version is left running). Revoke unused SSH sessions under **Settings → Sharing & access** or `t3 auth session revoke <id>`.

## Browser on a remote environment

On desktop use **Servers** or **Forwarded ports** in the command palette to forward a remote port to localhost. On mobile long-press a localhost link or choose **Open on this device**. Turning off **Settings → Sharing & access → Preview tunnel** on the host (or via [managed policy](./managed-policy.md#other-capabilities)) disables both. Streamed tabs still work.

### Browser host setup

The first streamed tab downloads about 120 MB of Chromium. On minimal Linux or Ubuntu 23.10+, run `sudo t3 browser setup` once to install libraries, fonts and the sandbox profile. Run CMDeck itself as a regular user.

## Link another environment

Enable **Settings → Labs → Linked environments** on both machines (or `"linkedEnvironmentsEnabled": true` in `userdata/settings.json`). Then open **Settings → Environments → Linked environments → Link** on the source (or run `t3 environment link <address> --pairing-code <code> --access <mode>`), select the target and access level. Links are one-way unless you choose **Also link … back**. They don't chain and expire after 30 idle days. If the target requires approval for new devices, linking waits up to 5 minutes for approval in **Settings → Sharing & access**.

The link and thread permissions both limit access. Below Full access, agents can modify only threads they start and skip project setup scripts. Prefer HTTPS or Tailscale (if a target's Tailscale Serve route is missing, its **Settings → Sharing & access** offers **Fix it**). For a private LAN IP over plain HTTP, put the exact IP in `NO_PROXY` to keep credentials out of proxies. An encrypted link won't fall back to plain HTTP.

### Read a linked machine's threads

Open a remote thread link to follow it read-only. Choose **Connect to interact** for files or actions.

### Continue a thread on another machine

Update both machines. Finish or stop subagents. On an idle thread choose **Continue on another machine** from the menu (long-press on mobile), select the destination and confirm. Choose **Add project and move** to clone a missing project.

The original becomes read-only. Recent messages travel with the thread. Recreate scheduled tasks on the destination.

- **Git** needs a commit. A new worktree receives unpushed commits, edits and new files. Ignored files stay behind. Push first for transfers over 50 MB. An already checked-out branch gives you a detached checkout. A divergent destination branch can block the move.
- Commit and push submodule edits and changed Git LFS content first. Commit parent gitlink changes or avoid **Skip** on the destination. Stage LFS renames, copies and deletions. LFS files arrive as pointers and need Git LFS and a trusted endpoint. LFS inside submodules can't move.
- **No project** allows 10,000 entries and 50 MiB. Ignored files, `.env` variants and `node_modules` stay behind. Links, nested repositories, special files and incompatible names can block transfer.
- Subagent threads stay behind. Check the report for leftover work and `t3code/moved/…` branches. If limited by the link, open the destination and choose **Make it a normal thread** to lift those restrictions.

## Manage or revoke access

In **Settings → Sharing & access** filter to the intended host first. Changes can affect every displayed environment. Revoke unused links and each session for a lost device. **Sign out all other clients** also ends unused pairing links and incoming machine links.

Use `t3 pair --scope orchestration:read` (repeatable, e.g. `source-control:write`, `filesystem:read`, `filesystem:write`, `terminal:operate`) to limit access. Re-pair to change scopes. The `relay:*` permissions belonged to T3 Connect and grant nothing in this build. Treat pairing URLs and codes as passwords—never paste them into logs or screenshots.

Switch off **Settings → Environments → Local environment** in the desktop app to run with no local server, WSL backend, or incoming connections while continuing to drive remote hosts through pairing or SSH (if a local background service uses the same CMDeck data folder, **Open in** still works locally).

## Guest links

This build removes T3 Connect, which guest links require, so CMDeck does not offer **Guest links** or **Share with guest**.

## Mobile notifications

Relay-delivered mobile push alerts and Live Activities required T3 Connect, so they are off in this build. The official mobile app still shows agent activity while it is open and connected to your host. For phone and browser alerts without T3's relay, see [Web Push notifications](./web-push.md).

See [Outside agents](./outside-agents.md) for MCP connections, [Cloudflare Tunnel](./cloudflare-tunnel.md) for your own tunnel, and [T3 Connect troubleshooting](./t3-connect-troubleshooting.md) only for saved T3 Connect routes from an older install.
