# Updating CMDeck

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

On web or desktop hover over **Update** in the sidebar to preview affected apps, servers, and providers. Check active threads before confirming. Choose **Later** to postpone desktop restart.

Use **Settings → Environments** for a single server or **Settings → Providers → Update** for one agent. Running chats keep their CLI until the session ends. On mobile use **Update all** in either section and the app store for the app itself.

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
- Updating from V1? See [Recover V1 threads](#recover-v1-threads).

## Update a connected server manually

| Situation                           | Action                                                                                                |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Background service / desktop server | Click **Update server** in **Settings → Environments** (desktop hosts relaunch automatically).        |
| Installed `t3` CLI                  | Run `t3 update <version>` on the host (then `t3 service restart` if you declined the restart prompt). |
| `npx` server                        | Stop the server and relaunch with `npx t3@<version>` and your usual flags.                            |

Each server checks npm/Homebrew/pnpm using its own local registry and proxy settings.

## Troubleshooting

For a version mismatch, update the side named in the notice. Reload the web app. Check that only one server owns the CMDeck data folder. If desktop reports incompatible migrations, use the last build that wrote the database or a compatible update.

### Update refused: old service launcher

If the error gives a `t3 service restart` command, run it on the host including any `--base-dir`, wait for reconnect, and retry the app update. Otherwise, for an unverified launcher or database timeout directing you to update manually, follow these steps.

**Manual updates make no automatic database backup.** Work from a terminal outside CMDeck. Stopping the service closes integrated terminals.

1. Identify the CMDeck data folder with `t3 service status`. Check `T3CODE_HOME` in the systemd unit (`cmdeck.service`) or macOS LaunchAgent (`~/Library/LaunchAgents/com.tehcnological.cmdeck.service.plist`), or `--base-dir` in Windows Task Scheduler (`cmdeck-<domain>-<user>`). Substitute that path throughout.
2. Disconnect all CMDeck desktop SSH environments for this home until recovery finishes. Stop the service without uninstalling it. Wait for both launcher and server to exit.
   - If you ran `__service-launcher` in the foreground, press `Ctrl-C` in its terminal.
   - Linux: `systemctl --user stop cmdeck.service` then check `systemctl --user status cmdeck.service` for inactive.
   - macOS: `launchctl bootout gui/$(id -u)/com.tehcnological.cmdeck.service` then wait until `launchctl print gui/$(id -u)/com.tehcnological.cmdeck.service` reports no service.
   - Windows: disable then end `cmdeck-<domain>-<user>` in Task Scheduler. Verify no `t3.exe` for this home remains.
3. Copy the database and any `-wal` and `-shm` files to a **new directory**. Verify all copies before proceeding. Before 0.1.0 use `state.sqlite`. For the default CMDeck data folder on Linux or macOS:

   ```sh
   mkdir -m 700 ~/cmdeck-backup && cp ~/.cmdeck/userdata/statev2.sqlite* ~/cmdeck-backup/
   ```

   On Windows use PowerShell:

   ```powershell
   New-Item -ItemType Directory "$HOME\cmdeck-backup" -ErrorAction Stop | Out-Null
   Copy-Item "$HOME\.cmdeck\userdata\statev2.sqlite*" "$HOME\cmdeck-backup\" -ErrorAction Stop
   ```

4. Run the host's update command, typically `t3 update --yes --base-dir ~/.cmdeck`. Use `"$HOME\.cmdeck"` in PowerShell. Keep the correct home and add `--channel nightly` if this host tracks Beta. Follow database progress in `userdata/logs/boot-service.log`.
5. Check `t3 service status --base-dir <home>`. If stopped, disabled or missing, run `t3 service install --base-dir <home>` with the updated CLI. Reconnect SSH once running.

## Recover V1 threads

First launch copies `state.sqlite` to `statev2.sqlite`. Later changes don't sync. Messages carry over, live sessions and checkpoints don't. Repeat key constraints on the next turn.

CMDeck does not have a whole-thread export command. Before a major server update, stop the server and back up your `userdata` directory (`~/.cmdeck/userdata` by default, or `<base-dir>/userdata`).

If a migrated transcript is missing, inspect your backup read-only without pointing a server at it:

```sh
sqlite3 -readonly /path/to/recovery-copy/state.sqlite
```

```sql
-- List legacy threads
.headers on
.mode tabs
SELECT thread_id, title, updated_at
FROM projection_threads
ORDER BY updated_at DESC;

-- Print one transcript
SELECT role, text, created_at
FROM projection_thread_messages
WHERE thread_id = '<thread-id>'
  AND role IN ('user', 'assistant')
ORDER BY created_at, message_id;
```
