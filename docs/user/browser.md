# Built-in browser

Open **Browser** in the right panel or select a dev server in **Servers**. Use the toolbar to pick an element, annotate a region for your prompt or record a flow. Set viewport, recording options, default profile and link handling in **Settings → Browser**.

Web and mobile stream tabs from the [host](./remote-access.md#browser-host-setup). Streamed tabs can't use your device's passkeys. On desktop, [forward remote ports](./remote-access.md#browser-on-a-remote-environment) to use your own browser.

## Agent browser access

**Settings → Browser → Agent browser access** applies to the next agent session for the environment or project. Turning it off leaves explicit [Claude in Chrome](./providers-claude.md#claude-in-chrome) settings intact. Choose **Take control** before interacting with an agent's tab, then release it to resume.

## Design critique

Ask an agent to review the design of the page in your preview. It resizes its tab to phone (390px), tablet (768px) and desktop (1280px) widths, checks light and dark, measures text contrast, and reads the page's accessibility tree, then reports a few findings with a screenshot at each width.

- **Start it**: With the preview open in a thread, open the command palette and choose **Critique this preview**. It adds the request to your draft; read it, add anything the agent should focus on, and send.
- **Better results with the skill**: Copy the [`design-critique` skill](https://github.com/Tehcnological/cmdeck/tree/main/skills/design-critique) folder into your agent's skills folder (e.g. `~/.claude/skills/` or `~/.agents/skills/`). The request works without it, but the skill carries the full rubric and severity rules.
- **Your tab stays yours**: If you are driving the preview tab, the agent opens its own tab on the same page instead of resizing yours.
- **Needs agent browser access**, and the page must load in the preview. A sign-in wall stops the review: the agent asks for a way in rather than critiquing the login page.
- It is an expert review, not an accessibility audit or certification.

## Import browser sessions

Close the source browser. In desktop **Settings → Browser → Browser profiles → Add profile**, choose **Import from** and approve any keyring prompt. This copies cookies once. Some sites require another sign-in. Check agent access before importing signed-in sessions.

- **macOS (Safari)**: Requires temporary **Full Disk Access** (grant in System Settings, quit/reopen CMDeck if macOS requires it, then reopen the import wizard). You can revoke Full Disk Access afterward.
- **Windows**: Supports Firefox, Zen, and Helium profiles using standard encryption. Other Chromium browsers use app-bound encryption and cannot be imported.
- Partitioned cookies are skipped on all platforms. Administrators can disable cookie import via [managed policy](./managed-policy.md#other-capabilities).

## Default browser on macOS

Select CMDeck in **System Settings → Desktop & Dock → Default web browser**. Switch back there too. Links open in the active browser panel or a new no-project thread.
