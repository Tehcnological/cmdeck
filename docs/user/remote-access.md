# Remote access

Drive CMDeck from your phone, browser, or another desktop app while your agents run on a host computer or server. The host must stay awake and running while you work.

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

### Mobile notifications

Push notifications and Live Activity updates were delivered through T3's relay,
so they are off in this build. The mobile apps still show agent activity while
they are open and connected to the host.

## Pair over a LAN or private network

- **Desktop host**: Enable **Settings → Sharing & access → Network access** (restarts desktop) and create a one-time pairing link.
- **CLI host**: Run `t3 up --lan` (background service) or `t3 serve --lan` (foreground), then run `t3 pair` to generate a QR code / pairing URL (`t3code://pair` opens directly in the desktop app).
- **Direct mesh**: Besides the local network and Tailscale, the desktop app lists an address for each WireGuard or mesh VPN interface on the host (`wg*`, `tun*`, `tap*`, `nebula*`, ZeroTier `zt*`, and macOS `utun*`). On macOS, `utun` also names other VPN clients' tunnels, so pick the one that matches the other device's network. These are plain `http` addresses; only use them over a network you trust.
- **Browser**: Every pairing link opens your host's own web app at the address you picked (LAN, Tailscale IP, or Tailscale HTTPS). CMDeck never sends a device to T3's hosted app (`app.t3.codes`). Phone browsers need the Tailscale HTTPS address for clipboard and other secure-context features. For custom CAs on Android, install the CA certificate in Android security settings.
- **Session lifetime**: Paired devices stay signed in while active; sessions unused for 30 days must re-pair.

### Reach one machine several ways

A host can have multiple routes (LAN, Tailscale, VPN, a public URL such as your own Cloudflare Tunnel, or SSH). CMDeck automatically learns LAN and Tailscale routes when network access is enabled (so pairing once over Tailscale is enough to use the LAN at home), reconnects over the route that worked last, and moves to a higher-priority route once that one is connected so switching never interrupts your session. Reorder or add routes in **Settings → Environments** (**Add route**). Each paired route has its own session and may grant different permissions.

### Tailscale HTTPS

Join both devices to a tailnet with [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates) enabled (on Linux, grant [operator permission](https://tailscale.com/docs/reference/troubleshooting/linux/linux-operator-permission)).

- **Desktop**: Enable **Settings → Sharing & access → Tailscale HTTPS**. CMDeck restarts and keeps the switch on. Until Tailscale serves the HTTPS address, the row says why: HTTPS certificates are off for the tailnet (it links to the admin console), another app holds the port, or Serve is not answering yet (the first certificate can take a minute). CMDeck keeps retrying, so fixing the cause is enough; turn the switch off to stop.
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

In the desktop app, open **Settings → Environments → Add environment → SSH** and enter a host or SSH alias (e.g. `user@example.com`). CMDeck downloads its runtime to `~/.cmdeck/runtime` on the Linux or Apple Silicon macOS host, starts or reuses a server, and manages port forwarding automatically.

- Provider CLIs must be on a non-interactive login shell's `PATH` (check with `ssh user@example.com 'sh -lc "command -v claude codex"'`).
- For 2FA/Duo hosts on macOS/Linux, enable SSH `ControlMaster` in `~/.ssh/config` and open a terminal SSH session first.
- Revoke unused SSH sessions in **Settings → Sharing & access** or `t3 auth session revoke <id>`.
- If you open the CMDeck app on the host itself while a server started over SSH uses the host's default CMDeck data folder, the app stops that server and uses the folder, and the SSH environment reconnects to the app's server. This interrupts work running on that server. A server from a newer CMDeck version is left running, and the app explains how to stop it.

## Browser on a remote environment

Browser tabs belong to the host environment so you and your agents share them from any device.

- **Streaming & local loading**: Web and mobile stream tabs from the host. In the desktop app, tabs you open for a remote environment load locally while routing `localhost` requests to the host over the **preview tunnel** (so element picker and annotations work locally).
- **Port forwarding (desktop)**: Forward any remote host port to your local `localhost` via the thread's **Servers** list or **Forwarded ports** in the command palette (`Cmd/Ctrl-click` forwards and opens in your browser).
- **Open on this device (mobile)**: Tap **Open on this device** on a streamed `localhost` tab or long-press a `localhost` link in chat for native touch scrolling.
- **Disable preview tunnel**: Turn off **Settings → Sharing & access → Preview tunnel** on the host (or via [managed policy](./managed-policy.md#other-capabilities)) to disable port forwarding and **Open on this device** (streamed tabs continue working).
- **Take control**: Click **Take control** before typing into an agent's tab, and release control when done.
- **Local servers**: CMDeck lists listening ports from your terminals and agents as `http://localhost:<port>` (set a script's **Preview URL** for HTTPS or subpaths). Disable discovery with `T3CODE_PORT_DISCOVERY=0`.

### Browser host setup

The first server browser tab downloads ~120 MB headless Chromium (shared with [HTML renders](./html-renders.md)). On Ubuntu 23.10+ or minimal Linux containers, run the one-time setup command on the host:

```sh
sudo t3 browser setup
```

This installs an AppArmor profile for Chrome's sandbox plus missing libraries and fonts. Never run the T3 server as root (Chrome's sandbox rejects root); if sandboxing is impossible on your host, set `T3CODE_SERVER_BROWSER_SANDBOX=0` in the server environment and restart.

## Link another environment

Link two CMDeck machines (beta) so agents on one can launch, message, delegate to, and manage threads on the other.

1. Enable **Settings → Labs → Linked environments** on **both** machines (or `"linkedEnvironmentsEnabled": true` in `userdata/settings.json`). It is off by default. While it is off, **Settings → Sharing & access** says so beside **Create link**, with **Turn on**. If an administrator's managed policy turns it off, it stays off and links are refused.
2. On the source machine, open **Settings → Environments → Linked environments → Link** (or drag from one machine's `+` to another on the Environments map, or run `t3 environment link <address> --pairing-code <code> --access <mode>`). Use **Link several…** or `--from <file>` for batch linking.
3. Links are one-way (tick **Also link … back** for two-way) and do not chain. Links expire after 30 days of inactivity and can be revoked in **Settings → Sharing & access** or **Forget**.

- **Address**: Use the target's `https` address, or a plain `http` Tailscale address: its MagicDNS name (`http://<machine>.<tailnet>.ts.net:<port>`) or its Tailscale IP (`100.64.0.0/10` or `fd7a:115c:a1e0::/48`). Plain `http` also works to a private LAN address (see **Plain HTTP on a LAN** below); other plain `http` addresses are refused, since the pairing code and the link's token would travel unencrypted. Other VPNs and some ISPs also use `100.64.0.0/10`, so an address there counts as Tailscale.
- **Approval**: If the other machine requires approval for new devices, linking waits up to 5 minutes for someone to approve it there in **Settings → Sharing & access**, then finishes on its own. **Deny** there fails the link.
- **Access boundary**: Agents never get more permissions on the target than the link's access level or their own thread mode. Below Full access, linked agents can only modify threads they started and skip project setup scripts.
- **Not answering**: A link that does not answer shows why for each address, such as a refused connection, a certificate this machine rejects, or an HTTP error. A Tailscale HTTPS address that refuses the connection usually means Tailscale Serve is off on that machine: turn on **Settings → Sharing & access → Tailscale HTTPS** there so CMDeck keeps the route across restarts. If that machine has Linked environments on but no Serve route to its port (for example a hand-made `tailscale serve` rule lost on reboot), its **Settings → Sharing & access** shows **Tailscale Serve route missing**; **Fix it** adds a route that stays after a restart. The row then reads **Tailscale Serve route added by CMDeck** with a **Remove** button, and turning off Linked environments removes the route too. CMDeck never changes Tailscale until you click it.
- **Delegation**: Agents can target a linked machine with `delegate_task`, or ask you to link an unlinked machine via an in-thread approval card. The card fills in the machine's address when the agent reached it, or when the name it uses is a saved machine or one of your Tailscale machines (at the default port). Check it, and edit it if needed, before you continue; nothing links until you confirm.
- **Plain HTTP on a LAN**: A link can use a machine's plain `http://` IP address in a private range (`10.x`, `172.16–31.x`, `192.168.x`) when it is the only kind of address offered. If you also offer an HTTPS or Tailscale address, as picking a machine from the list does when it has one, the link uses only that and never falls back to plain HTTP. Forget an existing encrypted link before switching to plain HTTP. Plain HTTP to any other address or hostname is refused, except loopback and Tailscale addresses. If the server sends its requests through a proxy, add the exact LAN address to `NO_PROXY` (ranges like `192.168.0.0/16` don't work). Otherwise the link's credentials pass through the proxy unencrypted.

### Read a linked machine's threads

Open a delegated task or thread link on a linked machine to follow it live (read-only) in the right panel without pairing your client directly. Click **Connect to interact** to pair and take action (one-click if the link has Full access and you can manage access). Files, images, and HTML renders stay on the remote machine until you connect directly.

### Continue a thread on another machine

A thread can move to a linked machine with its conversation and its code: commits you have not pushed, uncommitted edits and new files. Choose **Continue on another machine** from the thread's menu or the command palette (the thread's long-press menu on mobile), then pick the machine. The thread has to be idle.

You can also tell the agent to move it, for example "I need to wrap up, move this to my VPS". The agent can only ask: a card in the thread lets you pick the machine and confirm, or decline. Once you accept, the agent finishes its reply, then the thread moves and picks up where it said it would. Sending a message before then cancels the move.

If you choose a machine this app is connected to and it still needs a link, you can set up that link from the move card. If the project is missing, choose **Add project and move** to clone it on the destination as part of the move.

A **No project** thread continues in its own new folder under **No project** on the other machine. Update CMDeck on both machines first. The folder can contain up to 10,000 files and folders and must fit in a 50 MiB transfer. Files excluded by `.gitignore`, `.env` files and their variants, and `node_modules` stay behind. The move stops if the folder contains links, special files, nested Git repositories, or names with colons or backslashes. If the other machine treats two names as the same file, the move also stops. In both cases the original thread stays active.

A Git checkout continues in a new worktree of the project with the same repository. After either kind of move, the copy here becomes read-only with a way to open it there.

If the thread's branch is already checked out on the other machine, that checkout is left alone and the new worktree starts without a branch, on the thread's commit. Scheduled tasks that send to the thread stay on this machine and turn off the next time they run, so create them again on the other machine. Ignored files such as `.env` stay behind, and a move larger than 50 MB asks you to push the branch first. A long conversation arrives with its most recent messages. Review comments, terminal excerpts and page annotations come along when T3 Code is up to date on both machines. Submodules are checked out on the other machine from their remotes according to its worktree submodule setting (a move with uncommitted submodule or parent gitlink changes is refused if that setting is **Skip**—commit the parent gitlink change or choose another submodule setting on the other machine), so commit and push any changes inside a submodule first; run `git submodule init -- <path>` there if you later run Git submodule commands in the moved worktree.

If the other machine's branch is not checked out there and has commits this one lacks, the move is refused and nothing changes on either side. Outside **No project**, the thread's folder must be a Git repository with at least one commit.

Update CMDeck on both machines before moving a thread with Git LFS files or subagent branches. Stage any renames, copies or deletions of LFS files before moving. Commit and push new or changed LFS content first. LFS files inside a submodule cannot move.

Git LFS files arrive as pointers. To download their contents, the other machine needs Git LFS installed and a trusted LFS endpoint. If the agent cannot verify the endpoint, it will ask you to confirm it before downloading.

Let subagents finish or stop them before moving. Their threads stay on the original machine. The conversation brings their tasks and last reports, with shorter summaries for older tasks when space is limited.

If a subagent’s separate checkout has only pushed commits that the thread’s branch lacks, the report gives the remote commit. Unpushed work travels as a branch named `t3code/moved/…`. Its last commit includes any uncommitted changes. If the staged version differed, the preceding commit preserves it. These branches travel with the thread on later moves. The report lists work left behind, for example when a checkout contains unpushed LFS files or the bundle would exceed 50 MB.

If the other machine has one of these subagent branches checked out at a different commit, the move is refused. Switch that worktree to another branch before you try again.

Over a link with less than full access, the thread arrives limited the way that link's delegated work is: it runs at most in the link's mode, and its agent cannot change your other threads there or use that machine's links. Moving it from an app that is also connected to the other machine lifts this. Otherwise open the thread there and choose **Make it a normal thread**.

## Manage or revoke access

Manage pairing links and active client sessions in **Settings → Sharing & access** or via `t3 auth --help`.

The page covers every environment at once. It lists each client once, with when it last connected to each environment, followed by the pairing links still open. Pick one environment at the top on web and desktop, or in the filter on mobile, to see only that one; on web and desktop this also shows what belongs to that computer, such as network access and its MCP address.

The switches below, such as **Require approval**, change every environment shown that allows it. A switch is off and says "Mixed" while environments differ; turning it on turns it on everywhere.

Open a device to revoke it on every environment shown that lists it and that you can manage. **Sign out all other clients** signs out every client except this one, ends unused pairing links, and breaks the links other machines have to these environments. The app names any environment where a client may still have access, so you can try again there. Clients that only look alike stay separate sessions, because CMDeck can't tell whether they are the same device. If a device you revoke is also listed as a separate client, revoke that one too.

- **Scoped tokens**: Pass `--scope <scope>` (repeatable) to `t3 pair`, `t3 auth pairing create`, or `t3 auth session issue` to restrict permissions (e.g. `orchestration:read`, `source-control:write`, `filesystem:read`, `filesystem:write`, `terminal:operate`). Re-pair with a fresh link to change an existing client's scopes. The `relay:*` permissions belonged to T3 Connect and grant nothing in this build.
- Treat pairing URLs and codes as passwords—never paste them into logs or screenshots.

## Desktop app as a remote only

Switch off **Settings → Environments → Local environment** in the desktop app to run with no local server, WSL backend, or incoming connections while continuing to drive remote hosts through pairing or SSH (if a local background service uses the same CMDeck data folder, **Open in** still works locally).

## Troubleshooting

See [Outside agents](./outside-agents.md) for MCP connections, [Cloudflare Tunnel](./cloudflare-tunnel.md) for your own tunnel, and [T3 Connect troubleshooting](./t3-connect-troubleshooting.md) only for saved T3 Connect routes from an older install.
