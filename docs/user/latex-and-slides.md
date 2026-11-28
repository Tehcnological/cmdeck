# LaTeX and slide decks

CMDeck shows PDFs and PowerPoint files in the file view. It can also build a PDF from a LaTeX file, and agents can make slide decks with a presentation server you install yourself.

## Compile a LaTeX file

Open a `.tex` file in the file view and click **Compile PDF** in its toolbar. The PDF is written next to the source (`paper/main.tex` makes `paper/main.pdf`) and opens in the file view. When the build fails, the button lists the errors as `file:line: message`.

Agents can do the same with the `latex_compile` tool, in their own workspace. A thread in plan mode, or one that asks before every change, cannot use it: ask the agent to compile only from a thread that may write files, or click **Compile PDF** yourself.

### What you need

A LaTeX compiler on the machine that runs the CMDeck server (for a remote server, that machine, not your browser's). CMDeck uses [Tectonic](https://tectonic-typesetting.github.io/) when it finds `tectonic` on the server's `PATH`, and `pdflatex` (TeX Live, MiKTeX) otherwise. With neither installed the button does not appear. CMDeck never installs a compiler.

### Tectonic runs offline

Tectonic normally downloads the LaTeX packages a document needs the first time it sees them. CMDeck runs it with `--only-cached`, so a compile never reaches the network. If a build fails because a package is missing, run Tectonic once yourself in a terminal on the server (`tectonic main.tex`) to fetch what the document needs; later compiles in CMDeck use that cache. pdflatex uses the packages your TeX distribution has installed.

### Safety

A `.tex` file can come from anywhere, so a compile is locked down:

- Shell escape stays off (`-no-shell-escape` for pdflatex, `--untrusted` for Tectonic), so a document cannot run commands.
- pdflatex may only read and write files in the document's folder (`openin_any` and `openout_any` set to `p`). Tectonic does not use these settings: a document compiled with Tectonic can read any file the server's user can.
- So **Compile PDF** needs the terminal permission, not just file access. A device or link that can't open a terminal on the server can't compile either.
- Build files (`.aux`, `.log`) go to a temporary folder that is deleted afterwards. Only the PDF is copied back.
- A compile is refused when the document's folder holds a link that points outside the workspace, so TeX cannot read through it. Remove the link and try again.
- Each compiler pass has a two-minute limit. When it runs out, the compiler and every process it started are stopped.
- A thread or project that runs in a [container](./containers.md) is not compiled on the host. Compile inside the container from a terminal instead.

## Make slide decks

CMDeck shows `.pptx` files in the file view but does not make them itself. For agents that write decks, install [spec-driven-presentation-maker](https://github.com/aws-samples/sample-spec-driven-presentation-maker) (AWS Samples, MIT-0) as an MCP server on the server machine and add it to your provider (for Claude Code, `claude mcp add`). Its getting-started guide covers the install; the server runs locally with `uv` and writes decks to `~/Documents/SDPM-Presentations` unless you set `SDPM_OUTPUT_DIR`. Point that at a folder in your project to open the decks in CMDeck's file view.

CMDeck downloads and runs nothing for this. The presentation server's own installer and its first start download from GitHub; see its documentation for what it fetches.

The optional [`slide-decks` skill](https://github.com/Tehcnological/cmdeck/tree/main/skills/slide-decks) tells an agent how to use that server and where to save decks. Copy its folder into your agent's skills folder (for example `~/.claude/skills/`).
