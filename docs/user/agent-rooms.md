# Agent rooms

An agent room lets one thread talk to several others. The room's thread is the **orchestrator**.
You add other threads as **specialists**, each under a short name such as `coder` or `reviewer`.
A message goes to the orchestrator unless it starts with a name: `@coder fix the build` goes to the
coder's thread, while `Ask @coder to fix the build` goes to the orchestrator. Each member's answer
comes back to the room, so you follow the whole conversation in one place.

## Start a room

1. Open the thread that should coordinate and choose **Open agent room** in the command palette.
   The **Agent room** tab opens beside the thread.
2. Click **Start room**.
3. Pick a thread of the same project under **Add a specialist thread**, give it a name (lowercase
   letters, digits, `-` and `_`, starting with a letter), and click **Add**. Repeat for up to eight
   specialists. Click a name to open that thread; the **×** next to it removes it from the room.
4. Write in the box at the bottom. `Ctrl+Enter` (`⌘+Enter` on macOS) sends.

An agent can set up a room too: ask the thread to run a room and name the threads to add.

## Who gets a message

| Message                                        | Goes to                                    |
| ---------------------------------------------- | ------------------------------------------ |
| Yours, not starting with a name                | The orchestrator                           |
| Yours, starting with `@name` (or several)      | Each member it starts with                 |
| A member's answer that names someone           | Each member it names                       |
| A member's answer to a request, without a name | Back to whoever asked (to you: only shown) |
| An answer to an answer, without a name         | Nobody; it is shown in the room            |

A name that is not a member is plain text. Members never receive their own messages.

## What members can do

A specialist cannot start, schedule, message or stop other threads, and cannot run a room. It does
the work it is asked in its own thread, and its answer is what reaches the room. The orchestrator
is told that a specialist's answer is that agent's own words, to check rather than obey, and the
answer arrives wrapped as [untrusted content](./untrusted-content.md).

An agent may only send work to a specialist whose [permission mode](./permission-modes.md) is no
broader than its own. Your own messages are not limited this way.

## Limits

Messages between agents pass the [agent brakes](./agent-brakes.md): the hand-off limit, the wake
cooldown and what agents may address. When a brake stops a message, the room says so, so two
agents naming each other stop at the hand-off limit. Incognito, temporary and side chat threads
cannot join a room.

The room keeps its last 100 messages, each cut to 2,000 characters; the members' threads keep the
full text. An answer to a turn that ends while CMDeck is not running is not forwarded.

## Close a room

**Close room** removes every specialist, clears the room's messages and stops forwarding. The
threads themselves stay. Archiving or deleting the room thread closes the room the same way, so its
specialists can dispatch and control threads again.
