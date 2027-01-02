# Install CMDeck

Download the [desktop app](#desktop-app) from [CMDeck's GitHub releases](https://github.com/Tehcnological/cmdeck/releases) or install the CLI below on the computer with your code. On the Welcome page choose **Set up** for one [provider](#providers), install it if needed and sign in. Choose **Start**, open a folder and select [New thread](./thread-sidebar.md#start-a-thread).

> [!NOTE]
> CMDeck is an unofficial fork of T3 Code. Its desktop app is on
> [CMDeck's GitHub releases](https://github.com/Tehcnological/cmdeck/releases). The `t3.codes`
> installers, `npx t3`, the `t3` npm package, and T3 Code's GitHub releases and package-manager
> entries all install the official T3 Code, not CMDeck. For the command line, install CMDeck from
> builds you host yourself, as described below. The installer adds both a `cmdeck` and a `t3`
> command. CMDeck keeps its data in `~/.cmdeck` (set `CMDECK_HOME` to move
> it) and its server defaults to port 3783, so it can run next to the official T3 Code.
> Coming from the official T3 Code? See [Import from T3 Code](./import-from-t3-code.md).

## Command line

The installers in `scripts/` download a CMDeck build from your own mirror: any HTTP(S) server
laid out as `<mirror>/v<version>/SHA256SUMS` next to `t3-<version>-<platform>-<arch>.tar.gz`
(`.zip` on Windows). Set `T3CODE_RELEASE_BASE_URL` to the mirror and `T3CODE_VERSION` to the
version to install; without them the installer stops instead of downloading anything.

```bash
# macOS / Linux
T3CODE_RELEASE_BASE_URL=https://mirror.example/cmdeck T3CODE_VERSION=1.2.3 scripts/install.sh
```

```powershell
# Windows (PowerShell)
$env:T3CODE_RELEASE_BASE_URL = "https://mirror.example/cmdeck"
$env:T3CODE_VERSION = "1.2.3"
powershell -ExecutionPolicy Bypass -File scripts\install.ps1
```

The installer checks the archive against `SHA256SUMS` and installs the `t3` and `cmdeck` commands to `~/.local/bin`. If that folder is not on your `PATH` yet, it says so and, for zsh, bash on Linux, and fish, prints a command to add it. On Windows, `t3` works in the same PowerShell window right away; add the folder to your `PATH` for new windows. If a `t3` that the installer or the desktop app did not create is already there, it leaves that one alone and stops.

Run `cmdeck` (or `t3`) to open the web app, `cmdeck serve` for a headless server or [`cmdeck up`](./remote-access.md) for remote access. If a server already owns this data directory, use `cmdeck pair` to connect. See the [CLI reference](./cli.md).

### Intel Macs

There is no standalone `cmdeck` / `t3` binary or desktop build for Intel Macs. To run a server from source, [set up Node and Vite+](../operations/00_development.md#first-checkout), then run:

```sh
git clone https://github.com/Tehcnological/cmdeck
cd cmdeck && vp i && vp run build:desktop
node apps/server/dist/bin.mjs
```

## Desktop app

Download the installer for your computer from
[CMDeck's releases](https://github.com/Tehcnological/cmdeck/releases): the `.exe` for Windows x64,
the `.dmg` for Apple silicon Macs, or the `.AppImage` or `.deb` for Linux x64. The builds are not
signed: Windows SmartScreen asks before running the installer, and macOS blocks the first open
until you allow it in **System Settings → Privacy & Security**. Move CMDeck to Applications on
macOS so it can update itself. The app then [updates itself](./updating.md#desktop-app-updates)
from the same releases. The T3 Code releases, `winget`, Scoop, Homebrew, AUR, and nixpkgs packages
all install the official T3 Code. You can also build the desktop app from a CMDeck checkout
([development setup](../operations/00_development.md#first-checkout)).

- **Ubuntu and Debian**: Install the `.deb` package. CMDeck asks for your password when it installs an update.
- **Linux AppImage**: Make the file executable and run it directly (`chmod +x ./CMDeck-*.AppImage && ./CMDeck-*.AppImage`). Extracted copies cannot update themselves. If you already extracted the app, point your shortcut to the original AppImage. On Ubuntu or Debian, you can also install the `.deb` and use its launcher.

On Linux, spellcheck starts off, because turning it on downloads spelling dictionaries from Google.
Turn it on in **Settings → General → Spellcheck**.

### The `cmdeck` command

The desktop app bundles the command-line tool as `cmdeck`, with `t3` as a second name, and sets it up on first launch (manage anytime under **Settings → About → cmdeck command**). On macOS and Linux it adds a `cmdeck` link in `~/.local/bin` (or `~/bin`), and a `t3` link beside it when no other `t3` is there; on Windows it adds the app's command folder, which holds both, to your `PATH`, and both run from Command Prompt, PowerShell and Git Bash. Use **Add to PATH** if needed, then open a new terminal. Another `t3`, such as the official T3 Code's, stays as it is; use `cmdeck` for CMDeck.

- **Open a folder in the running desktop app**: Run `t3 app` (or `t3 app ../my-project`) from a terminal, or drag folders from your file manager onto the desktop sidebar.

### Windows Subsystem for Linux

Select a WSL distro in **Settings → Sharing & access** to run agents and projects inside WSL (install provider CLIs inside that distro). CMDeck manages its own server runtime inside WSL automatically. With **WSL only** on, the `t3` command installs inside that distro, where it uses the same server and data as the app.

## Mobile app

Install from the [App Store](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824) or [Google Play](https://play.google.com/store/apps/details?id=com.t3tools.t3code) (QR codes are also in **Settings → About → Mobile app**). The mobile app connects to a server on another machine with a pairing link via [remote access](./remote-access.md).

- Store builds work with both Stable and Nightly servers. Optional Android beta APKs are under [Android beta releases](https://github.com/pingdotgg/t3code/releases?q=android-beta-).
- If the mobile app crashes on launch, open **Settings → Diagnostics** on the next launch to copy recent startup crash reports.

## Providers

In **Settings → Providers**, select the machine running your agents. Choose **Add provider** for another account. If the service can't find a working CLI, set **Command** to its absolute path on that machine.

| Provider           | Install and authenticate                                                                                                                | Guide                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Codex**          | **Set up** on the Welcome page installs [Codex CLI](https://developers.openai.com/codex/cli) and signs in, or run `codex login`.        | [Codex](./providers-codex.md)             |
| **Claude**         | **Set up** on the Welcome page installs [Claude Code](https://claude.com/product/claude-code) and signs in, or run `claude auth login`. | [Claude](./providers-claude.md)           |
| **Grok Build**     | Enable Grok Build and sign in in Settings, or set `CURSOR_API_KEY`.                                                                     | [Grok Build](./providers-grok.md)         |
| **Antigravity**    | **Set up** on the Welcome page installs Google's CLI (or the managed runtime) and signs in with Google.                                 | [Antigravity](./providers-antigravity.md) |
| **OpenCode**       | Install [OpenCode](https://opencode.ai) and run `opencode auth login`.                                                                  | [OpenCode](./providers-opencode.md)       |
| **Kiro**           | Install [Kiro CLI](https://kiro.dev/docs/cli/) and run `kiro-cli login`.                                                                | [Kiro](./providers-kiro.md)               |
| **Pi**             | Install [Pi](./providers-pi.md) (Node.js 22.19+) and run `pi` → `/login`.                                                               | [Pi](./providers-pi.md)                   |
| **Muse Code**      | Install [Muse Code](https://dev.meta.ai/docs/muse-code) and run `muse login`.                                                           | [Muse Code](./providers-muse.md)          |
| **fx**             | Install [fx](https://fx.sh) and run `fx login`.                                                                                         | [fx](./providers-fx.md)                   |
| **GitHub Copilot** | Install the [Copilot CLI](./providers-copilot.md) (`npm install -g @github/copilot`), then sign in from the Welcome page or Settings.   | [GitHub Copilot](./providers-copilot.md)  |
| **ACP Registry**   | Add other agents in **Settings → Providers → Add provider → More agents**.                                                              | [ACP](./providers-acp.md)                 |

To run local models (Ollama, LM Studio, llama.cpp, vLLM, and other OpenAI- or Anthropic-compatible servers), see [Local models](./local-models.md).

### Provider check timeouts

If a working CLI times out, set `T3CODE_CODEX_PROBE_TIMEOUT_MS=60000` on the server or in [`service.env`](./background-service.md#configure-the-service-environment) and restart. Replace `CODEX` with `CLAUDE`, `CURSOR` (Grok Build), `ANTIGRAVITY`, `KIRO`, `FX`, `PI`, `MUSE`, `OPENCODE`, `COPILOT` or `ACP_REGISTRY`.

## Import projects and conversations

Open **Settings → Projects → Import projects and their threads** on the right environment, or **Settings → About → Welcome page → Open**. Choose **Review all** for Claude Code, Codex and Pi sessions active in the last 30 days. Enable Pi under **Add more agents** first. For your home, Downloads or temp directory, add the folder as a project first.

Repeat for more than 100 conversations or 4 GiB per project. Import skips duplicates and inactive sessions older than 30 days. It also skips sessions over 4 GiB, 100,000 records or 32 MiB of retained history. Imported threads keep the first prompt and recent messages (200 total), omitting attachments and tool activity. CMDeck hides the Welcome page's phone step because T3 Connect is removed; pair the official mobile app over Tailscale instead ([Remote access](./remote-access.md)). For an old T3 database, see [V1 recovery](./updating.md#recover-v1-threads).

### Data folder on a network or synced drive

CMDeck memory-maps up to 256 MiB of its database for faster reads. Memory
mapping is unsafe when the data folder is on a network share (SMB, NFS) or in a
cloud-synced folder (OneDrive, Dropbox, iCloud Drive, Google Drive): a dropped
connection or a sync can crash the server or damage the database. CMDeck turns
it off for UNC paths and those sync folders on its own. For any other network
mount, turn it off yourself and restart the server:

```bash
T3CODE_SQLITE_MMAP_BYTES=0 cmdeck serve
```

The value is the mapping size in bytes; `0` turns it off. A value that is not a
whole number also turns it off.

## Uninstall CMDeck

In the desktop app, open **Settings → About** and choose **Uninstall…**. The dialog lists exactly
what will go. **Remove app only** keeps your threads, settings and sign-ins, so a later install
picks up where you left off; tick **Also remove all CMDeck data** to delete those too. CMDeck then
quits and finishes on its own. On Windows the app's own uninstaller opens to remove the program.

From a terminal:

| Removes                                                         | Command                  |
| --------------------------------------------------------------- | ------------------------ |
| The background service, launchers and downloaded versions       | `cmdeck uninstall`       |
| That, plus the desktop app, its `cmdeck`/`t3` commands and PATH | `cmdeck uninstall --app` |
| That, plus all CMDeck data (threads, settings, sign-ins)        | `cmdeck uninstall --all` |
| Nothing; lists what the command would remove                    | add `--dry-run`          |

Uninstall only removes CMDeck's own files: its data folder (`~/.cmdeck`, or `CMDECK_HOME`), its
app profile, service and commands. The official T3 Code (`~/.t3` and its app), your projects,
worktrees outside CMDeck's data folder, and your providers' settings such as `~/.claude` or
`~/.codex` are never touched. A data folder that might not be CMDeck's, such as one set only
through `T3CODE_HOME` or one outside your home folder, is kept and listed; delete it yourself if
it is.

On Linux, CMDeck does not remove the app itself: delete the AppImage, or run
`sudo apt remove cmdeck` if you installed the `.deb`.
