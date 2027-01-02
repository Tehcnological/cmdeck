# FAQ

## What do I pay for?

CMDeck is free and open source (MIT). Use your existing Claude Code subscription or another [provider account](./install.md#providers). A phone or browser controls a host machine running CMDeck.

## Where did T3 Connect go?

This build removes T3 Connect and never contacts T3's relay. Reach your machine with Tailscale (works with the official T3 Code mobile apps) or your own Cloudflare Tunnel behind Cloudflare Access (browsers). [Remote access](./remote-access.md#choose-how-to-reach-the-host) · [Cloudflare Tunnel](./cloudflare-tunnel.md)

## Can I add a bunch of accounts for one provider?

CMDeck intentionally does not include an automatic multi-account switcher to avoid risking provider TOS bans. Adding a separate work/personal account is supported ([Codex](./providers-codex.md#use-multiple-accounts), [Claude](./providers-claude.md#multiple-accounts-and-presets)). For larger pools managed externally (e.g. via [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)), CMDeck can display pooled limits under Usage ([Connect a hub](./usage.md#connect-a-cliproxyapi-hub)).

## Can I use local models or an API key?

Yes. Point Pi, OpenCode, Claude, or Codex at Ollama, LM Studio, llama.cpp, vLLM, SGLang, Unsloth Studio, or any OpenAI- or Anthropic-compatible server, then mark the instance as running local models. Local instances lead the model picker and write your thread titles and commit messages, and background writing never falls back to the cloud on its own. See [Local models](./local-models.md), [Claude routers](./providers-claude.md#openrouter-and-local-routers), and [text generation](./text-generation.md).

## Where does my code go?

Your host runs the agent, which sends context directly to your configured provider (Anthropic, OpenAI, etc.)—never through CMDeck servers. CMDeck has no T3 Connect and never contacts T3's relay; remote traffic goes over Tailscale, your LAN, or your own Cloudflare Tunnel. CMDeck sends no telemetry: no usage events, crash reports, or traces, on any route. [Telemetry and network calls](./telemetry.md) lists the calls CMDeck does make, such as model catalog and update checks.

## Why is my provider missing?

Check the CLI and sign-in on the host. Set its [Command](./install.md#providers) if the server uses a different `PATH`. For server diagnostics see [Maintenance, power, and diagnostics](./diagnostics.md).

## Open source licenses

Open **Settings → About → Legal → Open source licenses → View licenses** or **Settings → About T3 Code → Open source licenses** on mobile. The [MIT license](https://github.com/pingdotgg/t3code/blob/main/LICENSE) covers source code. Public forks need [their own branding](https://github.com/pingdotgg/t3code/blob/main/TRADEMARK.md).
