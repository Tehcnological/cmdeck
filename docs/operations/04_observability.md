# Observability

This fork has no tracing or telemetry export: no OTLP exporters, no trace file, and no analytics. Server diagnostics stay on the machine: pretty stdout logs (not persisted, except SSH-managed launches at `~/.cmdeck/ssh-launch/<state>/server.log`), provider event logs under the logs directory, and event-loop stalls (>2 s) appended to `event-loop-stalls.ndjson` in the logs directory. Effect spans from `Effect.fn("Service.operation")` still name operations, but no tracer records or sends them; metrics live only in-process.

Logs directory: `<home>/userdata/logs` in production, `<worktree>/.t3/userdata/logs` for a linked worktree dev run, `~/.cmdeck/dev/logs` otherwise.

## Heap snapshots

On macOS or Linux, choose the state directory above. For a linked worktree, verify the process
before sending anything. Never signal Electron or the launcher.

```sh
state="${CMDECK_HOME:-${T3CODE_HOME:-$HOME/.cmdeck}}/userdata"  # or "$PWD/.t3/userdata" in a linked worktree
pid="$(jq -er '.pid' "$state/server-runtime.json")" && ps -p "$pid" -o command=
```

Only after confirming the target server, run `kill -USR2 "$pid"` **once**. This can pause it for
over a minute and needs roughly one heap's worth of free RAM. Avoid swapping hosts.

Open `$state/logs/server-<pid>-<timestamp>.heapsnapshot` in Chrome DevTools Memory. It contains
tokens, secrets and thread content. Never share publicly. Delete it when finished.
