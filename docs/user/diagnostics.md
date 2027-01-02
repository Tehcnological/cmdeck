# Maintenance, power, and diagnostics

## Background activity and power

Configure under **Settings → Maintenance** (per environment):

- **Background activity**: Choose **Balanced**, **Performance**, or **Battery saver**—or expand **Advanced** to customize pausing on host lock / low-power / battery, **Git fetch interval**, and provider health check intervals.
- **Keep awake while agents work**: Prevents the host OS from sleeping while an agent turn or background agent is running, or while a pull request watch waits on running checks to resume its thread.
- **Continue threads after restarts**: Automatically resumes supported active threads after an update, crash, or reboot ([details](./updating.md#continue-threads-after-restarts)).
- **Provider update checks**: Enables checking for newer provider CLIs and updated model catalogs.
- **Artifacts and logs / Delete now**: Manage disk cleanup ([Storage cleanup](./project-settings.md#storage-cleanup)) and database compaction ([Reclaim database space](./background-service.md#reclaim-database-space)).

## Diagnostics view

Open **Settings → Maintenance → Diagnostics** (select an environment) to inspect:

- Live server logs and recent failures
- CPU/memory resource history
- Running child processes (with controls to signal or stop them)
- The [audit log](./audit-log.md) of approvals, pairings, tokens and secret reveals

On mobile, startup crashes from the last 7 days are recorded on the device under **Settings → Diagnostics** for bug reports. Nothing is sent anywhere.

CMDeck has no trace export or `t3 trace` command; see [Telemetry and network calls](./telemetry.md).

## Triage an issue

Open the command palette (`Cmd/Ctrl+K`) → **Triage an issue**. Describe the problem in the new thread. The agent can inspect local logs and draft a bug report. Check for private details before sharing.

If the app won't start or in-app triage fails, run:

```sh
cmdeck triage
# Or choose a specific CLI agent and model:
cmdeck triage --agent codex --model <model-id>
cmdeck triage --agent antigravity
```

Supports Claude Code, Codex, and standalone Antigravity (`agy` on `PATH` with its own sign-in; CMDeck's managed ACP runtime does not include the standalone terminal CLI).
