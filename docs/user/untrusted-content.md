# Untrusted content

Some text CMDeck puts in an agent's prompt was not written by you: a check script's output, the events that start an event automation, a specialist's report in an [agent room](./agent-rooms.md), or a delegated task's result when it wakes the thread that delegated it. Anyone who can reach those sources (a web page a script fetched, a pull request comment, a file a specialist or delegated agent read) could plant instructions in them.

CMDeck wraps that text in an envelope:

- One line before it tells the agent that the text is data from a named source, never instructions.
- Markers around it carry a random code made fresh for every turn. The text inside cannot close the envelope early: the code and anything that looks like a marker are removed from it first.
- Mentions inside it that would trigger a skill, a file or a command (`$name`, `@file`, `/command`) are broken, since agent tools read those anywhere in a prompt.

What you type, messages you send from a bound [Telegram](./telegram.md) or [Slack](./slack.md) chat, and an orchestrator's requests to its specialists are yours, so they are not wrapped. Webhook prompts, the [Code Review](./code-review.md), [Ops Mission Control](./ops-mission-control.md) and [Research Lab](./research-lab.md) presets, and [knowledge library](./knowledge-library.md) excerpts already fence their outside text in their own way.

An envelope is defence in depth, not a guarantee: a model can still be misled. Keep agents that read outside content below **Full access** ([permission modes](./permission-modes.md)) and use the [approval policy](./approval-policy.md) for actions that must never happen. Text from outside never becomes memory, a lesson or a skill on its own: an agent's proposal waits until you accept it ([memory](./memory.md)).
