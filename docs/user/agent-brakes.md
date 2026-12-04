# Agent brakes

Agents in CMDeck can message other threads (`t3_thread_send`), hand them work (`delegate_task`) and
start new ones. The agent brakes stop two agents from answering each other forever, or one agent
from starting threads without end. They are always on, and the defaults leave ordinary delegation,
the Conductor and the presets alone. Change the limits in **Settings → Threads → Agent brakes**.
Changing them in Settings needs a session that may manage access, so a session limited to changing settings cannot loosen them. A full-access agent acts as you and is not stopped by this.

## What the brakes do

- **Hand-off limit.** Work that passes from one agent to the next counts as a hop: a thread you
  start is at hop 0, a thread it messages or delegates to is at hop 1, and so on. Past the limit
  the agent is told to stop and report to you. The count follows the work into linked
  environments. A turn you start always counts from zero again.
- **Wake cooldown.** The same agent may wake the same idle thread once per cooldown. A send
  inside a cooldown of up to a minute waits until it ends; a longer one is refused with the time to
  wait. A message to a thread that is already working only steers or queues, so it is not counted.
- **New threads per day.** Delegated tasks and thread launches by agents count against a daily
  limit for the environment (by UTC day). A retry of a launch that already happened is not counted.
- **What agents may address.** An agent cannot message its own thread, an incognito or temporary
  thread, or a side chat. To the agent, those threads look like they do not exist. An incognito or
  temporary thread cannot message other threads either, so nothing it does is kept elsewhere.
  Delegating from one is still allowed, because its subagents inherit its memory mode.

Every refusal is written to the [audit log](./audit-log.md) as `agent_brakes.refused`, with the
tool and the reason.

## Settings

| Setting             | Default | Range    | Meaning                                                   |
| ------------------- | ------- | -------- | --------------------------------------------------------- |
| Hand-off limit      | 4       | 1–20     | Longest chain of agents handing work to each other.       |
| Wake cooldown       | 30      | 0–600    | Seconds between two wakes of one idle thread. 0 is off.   |
| New threads per day | 200     | 1–10,000 | Threads agents may start in this environment per UTC day. |

These are server settings, so each CMDeck host keeps its own. Change them in
**Settings → Threads → Agent brakes**. On a headless server, set them in `userdata/settings.json`
in the CMDeck data folder (`~/.cmdeck` by default):

```json
{
  "cmdeck": {
    "agentBrakes": {
      "maxHops": 4,
      "wakeCooldownSeconds": 30,
      "dailySpawnBudget": 200
    }
  }
}
```

## What is not braked

Runs you start, scheduled task and bot runs, workflow steps, messages from chat channels such as
Telegram and Slack, a finished task waking the thread that delegated it, and a provider's own
subagents (see [Agent discipline](./agent-discipline.md) for their budget) are not agent-to-agent
messages, so the brakes do not count them. An agent adding a schedule to a bot is checked like a
message to the bot's thread, without the hop limit or cooldown.
