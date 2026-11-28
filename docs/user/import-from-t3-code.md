# Import from T3 Code

CMDeck keeps its own data folder, separate from the official T3 Code. To bring your T3 Code
threads, projects, settings and provider sign-ins over, run the import once:

```sh
cmdeck import t3 --plan   # see what would be copied; changes nothing
cmdeck import t3          # import
```

`t3 import t3` is the same command, and so is the older `cmdeck import-from-t3`.

When CMDeck starts with no threads and finds a T3 Code data folder, the app offers the import once
with the exact command to run. Dismiss it and it does not come back.

## Before you start

- **Quit CMDeck**, including its background service. The import replaces CMDeck's database, so it
  refuses to run while CMDeck is using it.
- T3 Code can keep running. The import takes a consistent snapshot of its database and never
  writes to T3 Code's folder; changes made in T3 Code after the snapshot are not imported.
- If T3 Code's database is newer than your CMDeck build, the import refuses. Update CMDeck first. An
  older database is fine: CMDeck upgrades the copy the next time it starts.

By default the import reads `~/.t3` and writes to CMDeck's data folder. Use `--source <folder>` for a
T3 Code folder elsewhere and `--base-dir <folder>` for a CMDeck folder elsewhere.

If CMDeck already has data, the import stops. `--force` moves CMDeck's current `userdata` and
`workflows` folders to `…backup-<time>` folders next to them, then imports. Nothing is deleted.

## What is imported

- Threads, projects, history and scheduled tasks.
- Settings, provider instances, keybindings and themes.
- Stored credentials: provider API keys and environment variables, source control and issue tracker
  tokens, and other secrets you entered in settings. CMDeck encrypts them on its next start (see
  [Secrets at rest](./secrets-at-rest.md)).
- Provider sign-ins T3 Code keeps itself, such as extra Codex accounts and Antigravity profiles.
  Sign-ins kept by the provider CLIs in your home folder (for example `~/.codex` or `~/.claude`)
  are shared by both apps and need nothing.
- Thread attachments, browser captures and your workflow files.

## What is not imported

- **Paired devices and sign-in sessions.** CMDeck gets its own identity so both apps can run side by
  side without confusing your devices. Every browser, desktop app and phone must pair with CMDeck
  again. In the official T3 Code iPhone app, add CMDeck as a new environment with a fresh pairing
  link (`cmdeck pair`); its T3 Code environment keeps working as before.
- **Linked environments and guest links.** Link other environments to CMDeck again. Guest links
  need T3 Connect, which CMDeck removes.
- **Remote connections saved in the desktop app.** The desktop app encrypts them with a key tied to
  the app, so add them again in CMDeck.
- Worktrees stay where they are: imported threads keep using them from T3 Code's folder. Don't
  delete T3 Code's `worktrees` folder while CMDeck threads still use them.
- Logs, caches, downloaded speech models and tools, installed runtimes and the background service.
  CMDeck downloads or rebuilds them when needed.

If a provider shows as signed out after the import, sign in again from its settings.

The import does not change T3 Code's data. SQLite may leave empty helper files (`statev2.sqlite-wal`
and `-shm`) next to T3 Code's database; they hold no data and T3 Code uses them normally.

## Import from Kiro Crew

`cmdeck import kiro` adds your Kiro Crew memory, lessons, bots, schedules, skills, MCP servers and
chats to CMDeck. Unlike the T3 Code import it keeps CMDeck's data and adds to it, and it never
writes to Kiro Crew's folder. Quit CMDeck first.

```sh
cmdeck import kiro --source kiro-export.zip --project ~/code/web --plan   # list what would be added
cmdeck import kiro --source kiro-export.zip --project ~/code/web          # import
```

The best source is the export zip from Kiro Crew's Settings > Imports page. Without `--source` the
import reads `~/.kiro/crew` directly and copies Kiro's memory database before opening it, so Kiro can
keep running. `--project` names the CMDeck project (its id or folder) that imported bots, schedules
and chats join; without it they are skipped.

Nothing imported is used until you review it:

- **Memory and lessons** wait in Settings > Memory as pending items. Accept the ones you want.
  Lessons Kiro scoped to one repository go to the `--project` project.
- **Bots** arrive deleted. Restore one to use it. A briefing longer than a bot's instruction limit is
  skipped; add that bot by hand.
- **Schedules** arrive turned off and ask before acting. Jobs that ran a script or shell command in
  Kiro are titled `Review:` and hold that code as text; read it before turning one on.
- **Chats** arrive archived and read-only, and memory and lessons never learn from them. Incognito
  and temporary Kiro chats, and older rotated chat segments, are left out.
- **Skills** (approved ones only) and **MCP servers** (turned off, without their environment
  variables and headers) are copied to `imports/kiro-crew` in CMDeck's data folder. Copy the ones you
  want into your provider's skill folder or MCP settings.

Never imported: secrets and API keys (text that looks like one is replaced with `[redacted]`),
telemetry ids, workflow definitions (they are Python code), webhook tokens, unapproved skills, run
history, and the export's host name and user name.

Running the import again adds only what CMDeck does not already hold from an earlier import.
