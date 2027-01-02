# Outside agents

Connect external agents (Claude Code or Codex in your terminal, ChatGPT, or any OAuth-capable MCP client) to your CMDeck environment over MCP to read projects/threads, launch and message threads, and monitor events. For the reverse direction see [MCP servers and skills](./tools.md).

**Access covers the environment.** A project ID selects a target without restricting access to it. Don't authorize a client that should only see one project.

Copy **MCP URL** in **Settings → Sharing & access** (or **Settings → Environments → Copy MCP URL**), or run `t3 mcp url` on the host. OAuth needs HTTPS or `localhost`.

- The MCP URL is the environment's own address followed by `/mcp`. Nothing goes through T3 Connect.
- Cloud assistants (like ChatGPT, Poke, or Claude) can only use it if that address is reachable from the internet, for example through a [Cloudflare Tunnel](./cloudflare-tunnel.md) you run. A Tailscale address only works from your own tailnet.
- Clients without OAuth support can use a [remote MCP token](./remote-mcp.md) from **Settings → Sharing & access** or `cmdeck auth mcp-token create` instead.
- To also reach other machines through the same connection, [link them](./remote-access.md#link-another-environment).
- The official T3 Code app also has a **Use T3 Code in another app (MCP)** wizard; it needs T3 Connect, so CMDeck does not show it.

## CLI clients and ChatGPT

- **Claude Code**:
  ```sh
  claude mcp add --transport http t3 https://<environment-address>/mcp
  claude mcp login t3   # add --no-browser on headless hosts
  ```
- **Codex**:
  ```sh
  codex mcp add t3 --url https://<environment-address>/mcp
  codex mcp login t3    # add --no-browser on headless hosts
  ```
- **ChatGPT / other OAuth MCP clients**: Add a custom remote MCP server pointing to `https://<environment-address>/mcp` (a public `https` address, such as your Cloudflare Tunnel) with **OAuth** authentication (no client ID or secret needed).

## Approve access and permissions

The first time an outside agent connects, approve its sign-in page (via an already-authorized browser, or a one-time code from **Settings → Sharing & access** or `t3 auth pairing create`).

- **Read only**: Inspect projects, threads, providers, and models.
- **Supervised → Full access**: Also launch, message, and stop threads up to the granted permission mode. Managing [workflow runs](./workflows.md) or using approval-skipping agent modes requires **Full access** (or your policy's maximum mode).
- Sign-ins last **30 days**; revoke anytime in **Settings → Sharing & access**.

Call `t3_thread_launch` with a `title`, a `message` and either `projectId` or `scratch: true`. Include a unique `clientRequestId` for recovery. Follow up with `t3_thread_wait` or `t3_thread_read`. Outside agents can't be woken automatically.

If a launch reply is lost, call `t3_thread_list` in the same session and environment before retrying. Pass the original `clientRequestId` and `projectId`. For Scratch, replace `projectId` with `allProjects: true`.

For local webhook testing with MCP Events (`io.modelcontextprotocol/events`), set `T3CODE_MCP_WEBHOOK_ALLOWED_HOSTS=localhost,127.0.0.1` on the server.

## Host scripts (`t3 thread`)

On the server machine itself, drive threads directly without OAuth:

```sh
id=$(t3 thread start . "Find why the tests are slow")
t3 thread send "$id" "Now fix it" --wait
t3 thread send "$id" "Start over: review the diff" --fresh
t3 thread show "$id"
t3 thread configure "$id" --provider codex --model gpt-5.5
t3 thread settle "$id"
t3 thread list
```

- Pass `--worktree <base-branch>`, `--title` / `--generate-title`, `--provider <id> --model <slug>`, `--option id=value` (e.g. `reasoningEffort=high` for Codex, `effort=high` for Claude), or `-` to read the prompt from stdin.
- Without `--worktree`, a thread starts where the project's new threads do by default. Pass `--local` to start it in the project folder even when that default is a new worktree.
- `--wait` prints the reply and exits `1` on failure/stop or `2` when waiting for user input. Add `--json` for structured output including the thread ID.
- `configure` changes the next turn's model. Wait for idle before switching providers.
- `send` answers a pending question. Use `--fresh` for a new session after answering. Literal `/clear` here sends text.
- Use `t3 thread unsettle` or send a message to reopen.
