# Ops Mission Control

Ops Mission Control is a ready-made [workflow](./workflows.md) that turns alerts into incidents. Each incident gets one agent thread that investigates it, and nothing is changed on your systems unless you approve the exact command:

1. A signal arrives: a webhook from your monitoring (Alertmanager, Grafana or anything that can POST JSON), a check script, or a start from a terminal, a scheduled task or an agent.
2. If no incident with the same key is open, it opens one: a new run with its own agent thread, which investigates and writes a summary. Signals with the same key while it is open are counted into it, with no new thread.
3. You get a question under **Needs you** with the summary and the latest evidence. Choose **investigate** to have the agent look again with the signals that came in since, or **resolve** when it is fixed.
4. In `propose` mode the agent may suggest one shell command as a fix. The question shows exactly the command that would run. It runs only if you choose **approve**, then the agent checks whether it worked. **deny** keeps the incident open without running anything.
5. When the source reports the alert resolved, or you choose **resolve**, the incident closes. A resolved signal also stops an investigation still under way, for example one waiting on a command approval.

## Add it

Open the command palette and choose **Add the Ops Mission Control workflow**. It adds `ops-mission-control.ts` to the workflows folder of your primary server, already approved, and opens it. This needs terminal access to that server.

Then tell it where to investigate, once:

```sh
t3 workflow store set ops-mission-control/config '{
  "project": "/home/user/infra",
  "autonomy": "observe"
}'
```

From Windows PowerShell, save the config in a file and pass `--value-file` instead: `t3 workflow store set ops-mission-control/config --value-file config.json`.

| Setting           | Meaning                                                                                                                                                                           |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `project`         | The project the incident threads run in, by folder or id. Required, and it must be a registered project.                                                                          |
| `autonomy`        | `observe` (default): investigate and summarize, never propose a command. `propose`: the agent may propose one fix, which needs your approval.                                     |
| `runtimeMode`     | The incident threads' [permission mode](./permission-modes.md). `approval-required` by default, so even read-only commands ask you first. The run then waits under **Needs you**. |
| `interactionMode` | `default` or `plan`. `default` by default.                                                                                                                                        |
| `model`           | Optional. `{ "instanceId", "model" }` for the incident threads. The project's default model otherwise.                                                                            |

## Send signals

**Webhooks.** Run `t3 workflow hooks` and copy the `signal` hook's path (it holds the hook's secret; prepend your server's address). Point your monitoring at it. It reads two kinds of JSON body:

- An Alertmanager or Grafana alert body. Each alert in it is its own signal, keyed by the alert's fingerprint.
- A flat body: `title` (or `summary`) is required; `source`, `status` (`firing` or `resolved`), `fingerprint`, `severity`, `resource`, `url` and `evidence` are optional. Without `evidence`, the whole body is the evidence.

A webhook's body never chooses the project, autonomy or permission mode: only the config above does.

**Check scripts.** Give a [scheduled task](./project-settings.md#check-scripts) a check script that exits 0 when something is wrong. Either have the script post its output to the hook, or tell the task's agent to start the workflow with it, for example: "Start the ops-mission-control workflow with title 'Backups failing' and the check output as evidence."

**By hand or from an agent:** choose **Start** on the Workflows page, or from a terminal:

```sh
t3 workflow start ops-mission-control --key disk-1 --input '{
  "source": "manual",
  "title": "Disk 91% full on db-1",
  "evidence": "df -h output..."
}'
```

Windows PowerShell strips the quotes from `--input`. Save the input in a file and pass `--input-file` instead:

```powershell
@'
{ "source": "manual", "title": "Disk 91% full on db-1", "evidence": "df -h output..." }
'@ | Set-Content input.json -Encoding UTF8
t3 workflow start ops-mission-control --key disk-1 --input-file input.json
```

A start may also set `project`, `autonomy`, `runtimeMode`, `interactionMode` and `model` for that incident; otherwise the config applies.

## Which signals are one incident

An incident's key is its source plus the sender's `fingerprint` when it gives one. Without a fingerprint, the key is the title and resource with times, ids and numbers taken out, so "Disk 91% full at 10:02" and "Disk 97% full at 11:40" are one incident. Send a `fingerprint` when two different alerts would otherwise look alike, such as two error-rate alerts with different thresholds.

- A firing signal opens an incident when none is open for its key, or counts into the open one.
- A `resolved` signal closes the open incident. With no open incident it does nothing, and so does a signal whose state is unknown.
- A firing signal after an incident was resolved opens a new incident with a new thread. Its agent is told about the earlier one.

## Notifications

With notification channels set up under **Settings → General → Notification channels** ([Telegram](./telegram.md) included), you hear about an incident when it opens ("Incident opened: …"), when it needs you, and when it is resolved. Signals counted into an open incident send nothing.

## Good to know

- Evidence reaches the agent as fenced data with mentions broken, so an alert's text cannot steer it. Each signal's evidence is cut to 8,000 characters and the agent's brief to 40,000.
- **An approved fix runs on the server as its user, outside any container**, in the project folder. Only approve a command you would run yourself.
- Each incident's run links its thread. `t3 workflow list --tag incident` lists every incident, open or resolved.
- `t3 workflow store list` shows each incident's record: its count, the last few signals and whether it is open.
