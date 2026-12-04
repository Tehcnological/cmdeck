# Decision service

CMDeck answers a few small questions on its own: which model a scheduled task's new thread starts
on, and which saved memory facts are worth a place in a turn's prompt. The same model can also
learn [lessons](./memory.md#lessons) and propose [skills](./memory.md#skill-proposals) from a project's chats. Each question has a fixed
rule that needs no model. A model is asked only when you have set one up **and** allowed it for
that question; anything it gets wrong, slow or unanswered falls back to the rule.

The decision service is advisory. It never approves, denies or hides anything a policy decides.

## Scheduled tasks pick a model that can run

When a scheduled task (or a webhook-triggered one) starts a new thread, CMDeck checks usage
limits before it starts:

- If the task's model has hit a usage limit, or is at 90% or more of one, the thread starts on the
  project's **fallback model** instead. Unattended runs leave that last 10% for your own turns.
- If no candidate can run, the task keeps its model and waits for the limit to reset, as before.
- Continuing an existing thread never changes its model.

You can also pin a model per difficulty tier in **Settings → Scheduled tasks → Model per
difficulty**. CMDeck rates each task's prompt as simple, medium or complex from its wording, and a
pinned tier's model is tried first. A tier left on **Task's model** keeps the task's own model. On a
headless server, set `cmdeck.routingTierModels` in `settings.json`, for example
`{ "simple": { "instanceId": "codex", "model": "gpt-5.4-mini" } }`.

The tier pins, the decision model and every consent below need a session that may manage access,
since they choose where prompts go. A session limited to changing settings cannot change them; a full-access agent acts as you.

## Memory facts

With memory on (`cmdeck.memoryEnabled`), every ranked fact reaches the turn by default. A model
you allow for this question can drop facts that do not help with the message. It can never add
one, reorder them, or touch your rules.

## Using a model

Decisions use a [text generator](./text-generation.md). Pick it in **Settings → Memory → Lessons → Decision model**, or clear it there to keep every question on its rule. On a headless server you can set it in `settings.json` instead:

```json
{ "cmdeck": { "decisionModel": { "instanceId": "my-ollama", "model": "qwen3:4b" } } }
```

Nothing is sent until a question also has your consent. Consent is per question:

- **Local**: allowed for every project, and only reaches a text generator whose address is on
  this machine, your local network or your tailnet.
- **Remote**: any configured text generator, allowed one project at a time.

Set them in **Settings → Memory → Decision consents**: pick a question, then allow it for
**All projects** (Local model only) or choose **Off**, **Local model only** or **Any model** for one
project. A project's own choice wins over All projects, and its reset button puts it back on All
projects. Without a consent a question uses its rule. Each consent is recorded with its time, and
granting or withdrawing one is written to the [audit log](./audit-log.md). [Lessons](./memory.md#lessons) use the same model and consent, set per
project in **Settings → Memory → Lessons**, and so do [skill proposals](./memory.md#skill-proposals) under **Skill proposals**. Both are on with **Local model only** for every project while the decision model is local, unless you turn a project off. CMDeck never calls a hosted decision service and never downloads a model.
