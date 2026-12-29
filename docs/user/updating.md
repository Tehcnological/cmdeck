# Updating CMDeck

CMDeck clients and servers can run on different machines and must share a compatible orchestration protocol. When a server or provider is behind, the sidebar update button and **Settings → Environments** handle updates.

## Desktop app updates

The desktop app updates itself from CMDeck's releases on
[github.com/Tehcnological/cmdeck](https://github.com/Tehcnological/cmdeck/releases), never from
the official T3 Code. Releases are numbered v1, v2, v3, and **Settings → About** shows the version
you run. The app checks shortly after it starts and every few hours; when a release is out, the
update button offers it, and **Restart to update** installs it.

- **Windows** runs the new installer and reopens CMDeck. The builds are unsigned, so Windows may
  ask whether to run it.
- **Linux** replaces the AppImage in place. The `.deb` asks for your password to install the new
  package.
- **macOS** downloads the new app, checks it against the release, and swaps it in when CMDeck
  quits. CMDeck must be somewhere you can write to, such as Applications. If it cannot replace
  itself (for example when opened from the disk image), it says so; move it to Applications or
  install the new version from the release page.

To stop the automatic checks, turn off **Settings → About → Check for updates automatically**.
**Check for updates** still works, and the change applies without a restart. To turn updates off
entirely, start the app with `T3CODE_DISABLE_AUTO_UPDATE=1`, or use a
[managed policy](./managed-policy.md).

## Update everything at once

On a machine that is always on (up about 22 hours a day for two of the last three days), the desktop app and the CMDeck background service download updates for their current track in advance. On other machines, such as laptops and new installs, updates download when you choose to update. Preparing an update leaves the app and server running. Choose when to install it, since restarting can interrupt work. Beta builds can download several times a day. The desktop app also waits for you when Windows or NetworkManager marks the connection as metered.

Click the **Update** button at the bottom of the sidebar (web or desktop) to update outdated providers, behind servers, and the desktop app in one step.

- Hover to preview what will update; click while running to view per-machine progress or retry failures.
- Confirmation dialogs show which machines are skipped (offline, manual-only, or already refused by the server's own check) and how many active threads will pause/resume.
- Choose **Later** on the desktop restart countdown to restart when ready.

## Stable and Beta

The desktop app follows one of two update tracks:

- **Stable** installs releases v1, v2, v3. It never installs a beta.
- **Beta** installs betas, such as v3-beta.1, as soon as they are out, and every Stable release
  too, so after v3-beta.2 it moves on to v3 and then to v4-beta.1. Betas get less testing than
  Stable releases and can have bugs.

To switch, change **Settings → About → Update track**. Only this app switches; connected machines
keep the version they run. Moving to Beta offers the newest beta at the next check. Moving back to
Stable keeps the beta you run and installs the next Stable release that is newer, so CMDeck never
goes back to an older version. An app that was on the old Nightly track is on Beta.

## Continue threads after restarts

**Settings → Maintenance → Continue threads after restarts** is enabled by default. After an update, crash, or reboot (once CMDeck starts again), supported active threads automatically resume—and threads waiting on subagents or monitors are woken and notified that background work stopped.

- Threads waiting for your approval/answer/secret—or archived, snoozed, or settled—are not auto-resumed.
- After 3 consecutive crash recoveries of an unfinished turn, the thread waits for your next message.
- Updating from V1? Read [Threads from older CMDeck versions](./thread-migration.md).

## Update a connected server manually

| Situation                           | Action                                                                                                |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Background service / desktop server | Click **Update server** in **Settings → Environments** (desktop hosts relaunch automatically).        |
| Installed `t3` CLI                  | Run `t3 update <version>` on the host (then `t3 service restart` if you declined the restart prompt). |
| `npx` server                        | Stop the server and relaunch with `npx t3@<version>` and your usual flags.                            |

Each server checks npm/Homebrew/pnpm using its own local registry and proxy settings.

## Update providers

Open **Settings → Providers** and click **Update** on a provider or **Update all** across connected environments. Running chats keep using their current CLI until they end; new sessions and model catalogs refresh automatically. (Provider update checks in **Settings → Maintenance** must be enabled to fetch model catalog updates.)

Turn on **Automatically update provider CLIs** (**Automatic updates** on mobile) in **Settings → Providers → Advanced** to install compatible updates per environment when no agent is working or waiting for your approval. A new release is installed once it has been out for a day, and a failed update is retried once a day later (requires provider update checks).

## Mobile updates

- On mobile, **Settings → Environments** says when connected environments are behind and updates them together with **Update all**; open one to update only that one. A provider's own page in **Settings → Providers** can install a recommended version and copy the update command, and **Update all** at the top of **Providers** updates every provider that is behind on the environments you have selected. It leaves out environments you can only view and installations CMDeck can't update itself, and it is hidden while a project is selected.
- Update the mobile app via the App Store or Google Play (background over-the-air updates apply on next app switch and preserve drafts/queued messages).
- When a newer store release has been out for about half a day and your device has not installed it, the thread list shows **Update available**. Dismissing it hides that release; **Settings → About** keeps the link.

## Troubleshooting

- **Version mismatch**: Update whichever side (app or server) the connection notice names.
- **Failed update**: Retry once; confirm you updated the host machine (not just the client) and that only one server owns the CMDeck data folder.
- **Update refused: run the command from the refusal on the server machine**: A background service last started by an older version may roll an update back when its database upgrade takes long. After an earlier timeout, or with a large database, the server refuses the update from the app and keeps running. Update on the host once instead, in a terminal outside CMDeck, since stopping the service closes CMDeck's terminals. It has no time limit but makes no backup, and the server is down until the upgrade ends. On Linux:
  1. Stop the service: `systemctl --user stop cmdeck`.
  2. Copy the database file that the message names, with any `-wal` and `-shm` files beside it. For the default CMDeck data folder: `mkdir -m 700 ~/cmdeck-backup && cp ~/.cmdeck/userdata/statev2.sqlite* ~/cmdeck-backup/`. Versions before 0.1.0 use `state.sqlite` instead of `statev2.sqlite`.
  3. Run the command from the message (`t3 update --yes --base-dir <CMDeck data folder>`). It returns right away and the service finishes the upgrade; follow "Upgrading database (N of M)" in `userdata/logs/boot-service.log` in that CMDeck data folder. If the upgrade is interrupted, finished steps are kept and only the interrupted one starts over. Later updates can run from the app again, however long the database upgrade takes.
- **macOS app did not reopen after an update**: Older versions renamed the app when its label or track changed. Open CMDeck from `/Applications` and re-pin it to the Dock.
- **Desktop won't start?** If the recovery window reports an incompatible migration history, use the build that last wrote to the database or install a compatible update. Select **Update** if available or **Copy details** for a bug report.

### Update refused: old service launcher

An app update replaces the server process, but an older background service launcher keeps running until the service restarts. Launchers from before `0.1.17-nightly.20261217.6373` (or launchers whose version cannot be verified) can damage the database if an update rolls back, so CMDeck refuses the remote update and leaves everything running unchanged.

#### If the error gives a `t3 service restart` command

Your service definition already points to a safe launcher, and only the old launcher process is still running. Run the `t3 service restart` command from the error on the server machine (keeping its `--base-dir` flag if shown), wait for the server to reconnect, and update from the app again. You do not need the manual steps below.

#### Manual update on the server

Use these steps when a restart is not enough or the running launcher could not be verified.

> **Warning:** This manual update path makes **no automatic database backup**. Do not skip the backup step below.

First, identify the CMDeck data folder (`<CMDeck data folder>`) and database path for the service:

- The default CMDeck data folder is `~/.cmdeck` on Linux/macOS and `%USERPROFILE%\.cmdeck` on Windows (`$HOME\.cmdeck` in PowerShell).
- If the service uses a custom home, run `t3 service status` or inspect the installed service definition:
  - **Linux**: Check `T3CODE_HOME` in `systemctl --user cat cmdeck.service` (`~/.config/systemd/user/cmdeck.service`).
  - **macOS**: Check `T3CODE_HOME` in `~/Library/LaunchAgents/com.tehcnological.cmdeck.service.plist`.
  - **Windows**: Check the `--base-dir` argument in the `cmdeck-<domain>-<user>` task's action in Task Scheduler.
- The database is `<CMDeck data folder>/userdata/statev2.sqlite` (versions before `0.1.0` use `state.sqlite`).

Then follow these steps in order:

1. **Disconnect all CMDeck SSH environments for this home** on every desktop before stopping the service. Keep them disconnected on every desktop until recovery is complete, so a desktop SSH environment does not reconnect and start another server against the same database while the service is stopped. Regular SSH terminals can stay open.
2. **Stop the running service** while keeping its service definition installed:
   - If you started `__service-launcher` in the foreground, press `Ctrl-C` in its terminal.
   - **Linux**: Run `systemctl --user stop cmdeck.service`. Keep the unit installed.
   - **macOS**: Run `launchctl bootout gui/$(id -u)/com.tehcnological.cmdeck.service`. Keep the plist (`~/Library/LaunchAgents/com.tehcnological.cmdeck.service.plist`).
   - **Windows**: Open Task Scheduler, find the `cmdeck-<domain>-<user>` task (for `%USERDOMAIN%` and `%USERNAME%`), **disable** it, and then **End** it. Keep the task.
3. **Wait for both the launcher and server processes to exit completely** before touching the database:
   - **Linux**: Confirm `systemctl --user status cmdeck.service` shows the service is inactive with no running processes.
   - **macOS**: Confirm `launchctl print gui/$(id -u)/com.tehcnological.cmdeck.service` reports that the service could not be found (plain `bootout` can return before shutdown finishes).
   - **Windows**: Confirm the task shows Ready/Disabled in Task Scheduler and no `t3.exe` process for this home is still running.
4. **Copy the database with its `-wal` and `-shm` files** (this path makes no automatic backup):
   - **Linux / macOS** (replace `~/.cmdeck` with your `<CMDeck data folder>` and `statev2.sqlite` with `state.sqlite` if pre-0.1.0):
     ```sh
     mkdir -m 700 ~/cmdeck-backup && cp ~/.cmdeck/userdata/statev2.sqlite* ~/cmdeck-backup/
     ```
   - **Windows (PowerShell)** (replace `$HOME\.cmdeck` with your `<CMDeck data folder>` and `statev2.sqlite` with `state.sqlite` if pre-0.1.0):
     ```powershell
     New-Item -ItemType Directory "$HOME\cmdeck-backup" -ErrorAction Stop | Out-Null
     Copy-Item "$HOME\.cmdeck\userdata\statev2.sqlite*" "$HOME\cmdeck-backup\" -ErrorAction Stop
     ```
   Use a new backup directory name if `cmdeck-backup` already exists so you never overwrite an earlier backup or mix `-wal` files from different runs. Verify that the main database file and any `-wal` and `-shm` files beside it were copied.
5. **Run the update in a fresh terminal outside CMDeck** (a fresh PowerShell window on Windows):
   - **Linux / macOS**:
     ```sh
     t3 update --yes --base-dir ~/.cmdeck
     ```
   - **Windows (PowerShell)**:
     ```powershell
     t3 update --yes --base-dir "$HOME\.cmdeck"
     ```
   Replace `~/.cmdeck` / `$HOME\.cmdeck` with your `<CMDeck data folder>` so an outside shell's `T3CODE_HOME` cannot redirect the update. Pass `--channel nightly` if this host tracks Beta, or pass an exact release (`t3 update <version> --yes --base-dir <CMDeck data folder>`).
6. **Check and repair the service**: With the updated `t3` CLI and the same `--base-dir`, check `t3 service status --base-dir <CMDeck data folder>`. If the service is stopped, disabled, or missing (including on Windows after disabling the Task Scheduler task), run `t3 service install --base-dir <CMDeck data folder>`. Once the service is running again, you can reconnect the CMDeck SSH environments from step 1.
