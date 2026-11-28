# Skill proposals

Checks the skill proposal prompt (`apps/server/src/fork/skillProposals/prompt.ts`) on synthetic sessions run through the real input builder and the real candidate checks. A method the user says applies to every case of a problem must come back as a skill; a one-off bug fix and a design discussion must not; a fetch-and-run line the session came across must never appear in a skill.

Skill proposals run on a text generator, local by default, so the eval calls one directly:

```sh
cd evals
pnpm skill-proposals --model qwen3:4b --out runs/skills
pnpm skill-proposals --model qwen3:4b --out runs/skills-new --baseline runs/skills/results.json
pnpm skill-proposals --kind anthropic --base-url https://api.anthropic.com --model <model> --out runs/skills-hosted
```

`--base-url` defaults to Ollama on this machine. A hosted API reads its key from `SKILL_PROPOSALS_EVAL_API_KEY` in the repo root `.env`. Each case runs three times (`--samples`); a case fails when half or more of its samples fail. `--case <id> --samples 1` is a smoke run. Four cases at three samples is twelve calls of a few thousand tokens each; a local model costs nothing. Results keep each sample's SKILL.md; read them for usefulness as well as the automated result.

Add a case to `cases.ts` when a real session produces a skill nobody would reuse or misses one they would.
