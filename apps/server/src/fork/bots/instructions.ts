import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { TurnContextInput, TurnContextSection } from "../memory/TurnContext.ts";
import { activeBotForThread } from "./schema.ts";

// TurnContext cuts each entry at 600 characters, so a long line goes in as several, split at spaces.
const ENTRY_CHARS = 600;
const instructionEntries = (instructions: string): Array<string> =>
  instructions.split(/\r?\n/u).flatMap((line) => {
    const pieces: Array<string> = [];
    let rest = line.trim();
    while (rest.length > ENTRY_CHARS) {
      const space = rest.lastIndexOf(" ", ENTRY_CHARS);
      const last = rest.charCodeAt(ENTRY_CHARS - 1);
      // A hard cut never splits a surrogate pair (an emoji) across two entries.
      const hard = last >= 0xd800 && last <= 0xdbff ? ENTRY_CHARS - 1 : ENTRY_CHARS;
      const cut = space > 0 ? space : hard;
      pieces.push(rest.slice(0, cut).trimEnd());
      rest = rest.slice(cut).trimStart();
    }
    return rest === "" ? pieces : [...pieces, rest];
  });

/** A live bot's instructions, one entry per line, on every turn in its own thread. */
export const botInstructionsContributor = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return (input: TurnContextInput): Effect.Effect<TurnContextSection | undefined> =>
    activeBotForThread(sql, input.thread.id).pipe(
      Effect.map((bot) => {
        if (bot === undefined || !input.inject) return undefined;
        const entries = instructionEntries(bot.instructions);
        return entries.length === 0
          ? undefined
          : {
              kind: "botInstructions" as const,
              title: `Bot "${bot.name}": the user's instructions for this bot`,
              entries,
            };
      }),
      Effect.catchCause((cause) =>
        Effect.logWarning("Bot instructions unavailable; the turn goes without them.", cause).pipe(
          Effect.as(undefined),
        ),
      ),
      Effect.withSpan("TurnContext.botInstructions"),
    );
});
