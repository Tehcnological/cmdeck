# Auto-Improvement

The Auto-Improvement is a ready-made [workflow](./workflows.md) that tries to improve a number your project prints, such as a benchmark's time or a bundle's size, and keeps only changes that really help:

1. It checks that `project` is a registered project, then you get a question under **Needs you** with every command it will run. Nothing runs until you choose **approve**.
2. It runs your metric command several times on the unmodified code, in a fresh worktree prepared like each iteration's (your project's setup script runs there too, in **Full access**), to measure how much the number varies by itself. That spread is the noise band: twice the standard deviation of those runs, or the floor you set if that is larger. The band scales with the best number so far, so after a change makes the metric 20 times smaller, the band is 20 times smaller too (never under the floor).
3. Each iteration starts a new agent thread in a fresh worktree of the best code so far, with one goal: make one focused change that improves the number.
4. The workflow checks the change itself, never by the agent's word. A change to any file outside the paths you allowed fails the iteration. Then your test command must pass, and the metric's median must beat the best so far by more than the noise band. If the test or metric command changed any file, the change is discarded, so what gets committed is exactly what was measured. A change that passes is committed and becomes the base of the next iteration. Anything else is discarded and its worktree removed.
5. It stops after the maximum number of iterations or when the time budget runs out, whichever comes first.
6. When a change was kept, you get a second question with the draft pull request exactly as it would be opened, results table included. Choose **open** and an agent pushes the branch and opens it as a draft, against the branch `baseRef` names (the current branch by default). Choose **discard** and nothing leaves your machine.

## Add it

Open the command palette and choose **Add the Auto-Improvement workflow**. It adds `auto-improvement.ts` to the workflows folder of your primary server, already approved, and opens it. This needs terminal access to that server.

## Start a run

Choose **Start** on the Workflows page, start a run from a terminal on the server or a scheduled task, or ask an agent to start one:

```sh
t3 workflow start auto-improvement --key app-bench-1 --input '{
  "project": "/home/user/app",
  "objective": "Make the parser faster without changing its output.",
  "metric": "node bench/parse.mjs --seed {seed}",
  "direction": "lower",
  "pattern": "parse: ([0-9.]+) ms",
  "test": "npm test",
  "allow": ["src/parser/**"]
}'
```

Windows PowerShell strips the quotes from `--input`. Save the input in a file and pass `--input-file` instead:

```powershell
@'
{ "project": "C:/Users/user/app", "objective": "Make the parser faster.", "metric": "node bench/parse.mjs --seed {seed}", "direction": "lower", "allow": ["src/parser/**"] }
'@ | Set-Content input.json -Encoding UTF8
t3 workflow start auto-improvement --key app-bench-1 --input-file input.json
```

| Input           | Meaning                                                                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `project`       | The project's folder or id. It must be a registered project. Git and the commands run in its folder.                                            |
| `objective`     | What to improve, in words, for the agents.                                                                                                      |
| `metric`        | Prints the number. `{seed}` in it becomes the run's seed, 1 to `runs`, so every measurement can be repeated by hand.                            |
| `direction`     | `lower` or `higher`: which way is better.                                                                                                       |
| `pattern`       | Optional. A regular expression for the number: its last match counts, its first group if it has one. By default, the last number in the output. |
| `test`          | Optional. Must exit with code 0 for a change to be kept. Without it, the metric alone decides.                                                  |
| `allow`         | Paths agents may edit, as globs. `**` crosses folders, and a folder name covers everything inside it.                                           |
| `baseRef`       | Optional. Where to start. `HEAD` by default.                                                                                                    |
| `runs`          | Optional. Metric runs per measurement. 5 by default, 2 to 20.                                                                                   |
| `floor`         | Optional. The smallest noise band, in the metric's units. 0 by default.                                                                         |
| `maxIterations` | Optional. 5 by default.                                                                                                                         |
| `budgetMinutes` | Optional. 120 by default. Checked before each iteration, and an agent's turn ends when it runs out.                                             |
| `model`         | Optional. `{ "instanceId", "model" }` for the agents. The project's default model otherwise.                                                    |

## The results table

The run's result, the second question and the pull request all carry the same table: every measurement with its seed and value, the median, whether it was kept and why, the commits, and the exact commands. To check a row, check out its commit and run the command for each seed.

## Good to know

- **The commands run on the server as its user, outside any container**, on code an agent wrote. That is true even when the project runs agents in [containers](./containers.md). Only approve commands you would run yourself on that code.
- Keep your metric's and tests' own files out of `allow`. An agent that may edit the ruler can make any change look good.
- The output the metric must parse is the last 4,000 characters of what it prints.
- What earlier agents said, and the end of failing test output, reach the next agent as fenced data with mentions broken, so they cannot steer it.
- Agents are told not to commit. If one does, its commits are checked like any other change.
- The kept worktree stays until you remove it, so you can look at the change before opening the pull request.
- A discarded worktree that an agent's session still has open is removed again at the end of the run. One still in use then stays a registered worktree, listed in the result's `leftovers`, for you to remove later.
