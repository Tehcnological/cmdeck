import { describe, expect, it } from "@effect/vitest";
import { APP_CLI_NAME } from "@t3tools/shared/appIdentity";
import type { Command } from "effect/cli";

import { makeCli } from "../binCli.ts";
import { resolveFeedbackSubject } from "./FeedbackReport.ts";

const listedPaths = (command: Command.Command.Any, prefix: string): ReadonlyArray<string> => {
  const path = prefix === "" ? command.name : `${prefix} ${command.name}`;
  return [
    path,
    ...command.subcommands.flatMap((group) =>
      group.commands
        .filter((child) => !child.unlisted)
        .flatMap((child) => listedPaths(child, path)),
    ),
  ];
};

describe("resolveFeedbackSubject", () => {
  it("keeps every listed t3 command as the subject", () => {
    const paths = listedPaths(makeCli({ cloudEnabled: true }), "");
    expect(paths).toContain(`${APP_CLI_NAME} thread send`);
    expect(resolveFeedbackSubject("t3 thread send", [])).toBe("t3 thread send");
    // Stored subjects keep upstream's `t3` form whichever CLI name the agent used.
    const t3Path = (path: string) => path.replace(APP_CLI_NAME, "t3");
    expect(paths.filter((path) => resolveFeedbackSubject(path, []) !== t3Path(path))).toEqual([]);
  });
});
