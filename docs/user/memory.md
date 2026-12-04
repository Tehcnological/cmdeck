# Memory

CMDeck can remember rules and facts across threads and give them to agents at the start of each turn. Memory is off until you turn it on, and it stays on the server it was saved on.

## Turn it on

Open **Settings → Memory** and turn on **Remember across threads**. While it is off, nothing is given to agents, nothing is saved, and agents' memory tools refuse.

With several machines connected, the page shows one machine at a time: pick it at the top. Each machine has its own switch and its own memory.

## Save something

- Type `/remember` followed by the text in a thread's composer, for example `/remember use pnpm, never npm`. It is saved as a rule for the thread's project and used from the next turn. The confirmation has **Undo**.
- Agents can propose items with their memory tools. A proposal is not used until you accept it.

A **rule** is given to every turn it applies to. A **fact** is given only when it matches what the turn is about.

## Review and edit

**Settings → Memory** lists what is saved. Filter by status (active, proposed, retired) and scope (everywhere, one project, every checkout of a repository, a bot, one thread). The list shows 500 items at a time, most recently changed first; **Older** and **Newer** move between pages.

- **Accept** a proposal to start using it.
- **Edit** changes the text or whether it is a rule or a fact. Scope and source stay as they are.
- **Retire** stops an item being used; **Restore** brings it back with the status it had, so a rejected proposal comes back as a proposal.
- **History** shows every change. **Restore this version** saves that version again as a new change.
- Select several items, or **Select all** on the page, to accept, retire, restore or replace text in all of them. You see a preview of what changes before you apply it. If an item changed since you selected it, nothing is applied until you refresh. A replacement that would make an item longer than 4,000 characters is refused.

Every change is kept, so every action can be undone, except forgetting a thread (below).

## Lessons

CMDeck can learn from your chats: when you correct an agent ("no, use pnpm here"), it proposes that correction as a fact for the project.

1. Pick a [decision model](./decisions.md#using-a-model) under **Settings → Memory → Lessons → Decision model**. Lessons are read by that model, never by a hosted service.
2. While the decision model is on this machine, your local network or your tailnet, every project is set to **Local model only**. With a model anywhere else, every project is off.
3. To change one project, choose its setting in **Settings → Memory → Lessons**. **Off** stops reading it. **Local model only** reads the project's chats only while the decision model is local. **Any model** allows whichever decision model you set, and is never the default. A project's own setting always wins.

A thread is read after it has been quiet for three hours, or sooner once 30 new messages have built up. Only what you typed and what the agent answered is read. Tool output, command and monitor output, messages from other threads, scheduled and webhook prompts are never read, so text an agent came across cannot become a lesson. Incognito and temporary threads are never read.

Each lesson arrives as a proposed fact for the project. Accept it to start using it, or edit it into a rule first if it should apply to every turn. Turning a project off stops any further reading; lessons you accepted stay until you retire them.

## Skill proposals

When an agent works out a procedure you will want again, such as a way to track down flaky tests, CMDeck can draft it as a skill your agents load on their own. Skill proposals use the same [decision model](./decisions.md#using-a-model) and the same default as lessons: **Local model only** for every project while the decision model is local, otherwise off.

1. In **Settings → Memory → Skill proposals**, change a project's setting the same way as for lessons.
2. After a thread in that project has been quiet for three hours, the decision model reads what you and the agent wrote and the list of commands and edits the agent made (never their output), and drafts a skill only if the procedure would work again on something else.
3. Review the draft under **Skill proposals**: open **Show SKILL.md**, pick Claude, Codex or Cursor, and choose **Approve** to write it into that tool's skill folder in your home folder, or **Reject**. A rejected draft stays in the list, and **Reopen** puts it back for review. For 30 days after a draft is proposed and rejected, CMDeck does not propose another skill with the same name.

A thread is skipped when it made fewer than five tool calls, touched a credential file such as `~/.ssh`, `~/.aws` or an `.env` file, is incognito, temporary, archived or imported. Drafts have secrets redacted, and a draft with a command that downloads and runs code, deletes recursively or writes outside the project is dropped.

Nothing is written to a skill folder until you approve it. If a skill with the same name is already there, CMDeck asks before replacing it, and the old one moves to CMDeck's archive and shows in the list; to get it back, archive the new skill and **Restore** the old one. A skill CMDeck wrote that no run uses for 30 days, even a run that failed or that you stopped, also moves to the archive; **Restore** puts it back. CMDeck never deletes a skill, and never moves one on its own that it did not write. Agents can list, reject, reopen, archive and restore skills with CMDeck's tools, but only you can approve one.

## Memory modes

The memory chip in the composer shows the thread's mode:

| Mode       | Uses saved memory | Saves new memory |
| ---------- | ----------------- | ---------------- |
| Persistent | Yes               | Yes              |
| Incognito  | Yes               | No               |
| Temporary  | No                | No               |

Choose **Promote to persistent** to go back. An agent can make its thread more private when you ask, but only you can make it less private. A forked thread, subagent or side chat starts with its parent's mode.

Memory kept by a provider itself, such as Claude Code project memory or Codex memories, is outside CMDeck's control and follows the provider's own settings.

## See what a thread was given

Choose **Memory used here** from the memory chip. The panel lists the items each turn received, newest first. The items are added to what the provider receives, never to the thread's messages, so they do not show in the transcript.

With **Context window** on in thread details, **Added by CMDeck** shows how much the last turn carried from CMDeck: working rules, bot instructions, the state card, memory, composer contexts and attachments. Text is counted in characters and attachments in bytes, not tokens. Everything else in the context window (the provider's own instructions, tools and conversation history) is assembled by the provider and is not broken down.

## Forget what a thread taught

If a thread held a secret or bad advice, choose **Forget memories from this thread…** from the thread's menu, or **Forget memories…** at the top of its **Memory used here** panel. In **Settings → Memory**, each saved item names the thread it came from; click it to do the same from there.

You first see every item the thread saved or proposed, in any scope and status. **Delete and stop learning** deletes exactly those items with their history and search data, and stops the thread from saving anything new, including lessons and skill proposals drawn from it. A thread forked from it is stopped too. If the thread saved something after you opened the preview, nothing is deleted until you look again.

Deleting cannot be undone. Stopping can: choose **Allow learning again** in the thread's memory panel or under **Forgotten threads** in Settings. The thread can then teach again, including from messages it already has. Items imported from Kiro Crew have no thread and are not listed; retire them by hand.

An agent can do the same for its own thread when you ask it to, and never for another thread.
