# Local engines

**Settings → Inference → Local engines** starts and stops the model engines installed on the
environment's computer, and pulls, loads and removes their models: LM Studio, Ollama, llama.cpp
(`llama-server`) and Unsloth Studio on every system, and MLX (`mlx_lm.server`) on Apple silicon
Macs. It needs the
**Manage providers** permission.

CMDeck never installs an engine or runs a package manager. An engine that is not installed shows a
link to its install instructions; install it, then press **Refresh**. CMDeck looks for each engine on
`PATH` and in its usual install folder (for example `~/.lmstudio/bin` for LM Studio's `lms`, and
`~/.unsloth/studio` for Unsloth Studio's `unsloth` command). On
Windows, a folder you add to your `PATH` while CMDeck runs is found on the next **Refresh**.

## Start an engine

Press **Start**. A started engine is added to your [inference servers](./local-models.md) as
`<engine> (local)`, or an existing entry for the same port is turned back on, so you can pick its
models right away. Turn off **Add to inference servers when started** in **Launch settings** to skip
that. An engine that is already running, for example from Ollama's own app, shows as running; press
**Add as inference server** on its card to register it without starting a second copy. CMDeck checks it with the API key of its inference server, if it has one. When
another program answers on the port, or the engine rejects that key, the engine's card says so
and Start does not launch a second copy.

- **LM Studio** starts its server with `lms server start`, and loads the model set in **Launch
  settings**, if any. LM Studio keeps running its server itself, so **Stop** runs `lms server stop`.
- **Unsloth Studio** starts with `unsloth studio` on the port in **Launch settings**, reachable from
  this computer only, as a process CMDeck holds; **Stop** ends that process and the model server it
  runs. For network access, use Studio's own **LAN access** setting, which asks for its admin
  password. A Studio you opened yourself (its desktop app, or `unsloth studio` in a terminal) shows
  as running and is stopped where you started it. Studio is never added to your inference servers
  on its own, because its API needs a key you create in Studio: while it runs without one, its card
  offers **Add with its key** (and **Stop** if CMDeck started it). **Load** takes only a model
  Studio has already downloaded. See [Unsloth Studio](./local-models.md#unsloth-studio).
- **Ollama, llama.cpp and MLX** run as processes CMDeck holds. They stop when you press **Stop** or
  when the CMDeck server shuts down. An engine started elsewhere has to be stopped where it was
  started.

**Launch settings** holds the port, whether other devices on your network may reach the engine
(**Local network** has no password), the model to serve, context length and other engine options,
and **Extra arguments**. Extra arguments are passed to the engine as separate words, never through a
shell. Values after options such as `--api-key` are hidden in the logs.

## Models

While an engine runs, its models are listed. **Pull** downloads a model by name (`qwen3:8b` for
Ollama, `qwen/qwen3-8b` for LM Studio) in the background; progress shows in **Logs**. LM Studio
removes models in its own app, and llama.cpp and MLX serve the model set in **Launch settings**.
Unsloth Studio lists its chat models, with **Load** and **Unload**, once it is added with its key;
it downloads and removes models in its own app.

## Privacy

Nothing is checked while the page is closed. With it open, CMDeck asks each engine on its configured
port at `127.0.0.1` and runs its version command, and checks again every few seconds while an
engine starts, a download runs, or CMDeck holds an engine process. A download only happens when you, or an agent you
asked, pulls a model. Agents can read engine status, start and stop engines, and manage models with
the `local_engines_status`, `local_engine_control` and `local_engine_model` tools when their thread
has full access; only you change launch settings.
