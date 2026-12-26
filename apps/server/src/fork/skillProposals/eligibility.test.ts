import { describe, expect, it } from "@effect/vitest";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

import { ineligibility, touchesSensitivePath, usesSkill } from "./eligibility.ts";
import { command, toolCalls } from "./skillProposals.testkit.ts";

type Thread = Pick<OrchestrationV2AppThread, "archivedAt" | "historyOrigin">;
const live: Thread = { archivedAt: null, historyOrigin: "native" };

describe("ineligibility", () => {
  const cases: ReadonlyArray<
    readonly [
      string,
      Thread,
      boolean,
      ReturnType<typeof toolCalls>,
      ReturnType<typeof ineligibility>,
    ]
  > = [
    ["a busy, ordinary session", live, true, toolCalls(5), null],
    [
      "an archived thread",
      { ...live, archivedAt: DateTime.makeUnsafe(0) },
      true,
      toolCalls(9),
      "archived",
    ],
    ["an imported thread", { ...live, historyOrigin: "v1_import" }, true, toolCalls(9), "imported"],
    ["an incognito or temporary thread", live, false, toolCalls(9), "private"],
    ["too little tool use", live, true, toolCalls(4), "few-tools"],
    [
      "a read of ~/.ssh",
      live,
      true,
      [...toolCalls(5), command("cat ~/.ssh/id_ed25519")],
      "sensitive",
    ],
    [
      "a Windows .aws path",
      live,
      true,
      [...toolCalls(5), command(String.raw`type C:\Users\me\.aws\credentials`)],
      "sensitive",
    ],
    ["an .env file", live, true, [...toolCalls(5), command("source .env.local")], "sensitive"],
    [
      "cloud metadata",
      live,
      true,
      [...toolCalls(5), command("curl http://169.254.169.254/latest/")],
      "sensitive",
    ],
  ];
  it.each(cases)("%s", (_name, thread, writes, toolItems, expected) => {
    expect(ineligibility({ thread, writes, toolItems })).toBe(expected);
  });
});

describe("touchesSensitivePath", () => {
  it("ignores ordinary paths and a sentence's full stop", () => {
    expect(touchesSensitivePath("pnpm test src/parser.test.ts")).toBe(false);
    expect(touchesSensitivePath("Fixed the parser.")).toBe(false);
    expect(touchesSensitivePath("cat server.pem")).toBe(true);
    expect(touchesSensitivePath("cat server.pem.")).toBe(true);
  });

  it("catches a credential folder named as a whole and extensionless secret files", () => {
    expect(touchesSensitivePath("tar czf keys.tar ~/.ssh")).toBe(true);
    expect(touchesSensitivePath("cp -r ~/.aws backup")).toBe(true);
    expect(touchesSensitivePath(String.raw`dir C:\Users\me\.gnupg`)).toBe(true);
    expect(touchesSensitivePath("cat credentials")).toBe(true);
    expect(touchesSensitivePath("ls secrets")).toBe(true);
  });
});

describe("usesSkill", () => {
  it("sees a slash or dollar mention, a read of its folder, or a Skill tool call", () => {
    expect(usesSkill(["/flaky-test-triage please"], "flaky-test-triage")).toBe(true);
    expect(usesSkill(["use $flaky-test-triage"], "flaky-test-triage")).toBe(true);
    expect(usesSkill(["cat ~/.codex/skills/flaky-test-triage/SKILL.md"], "flaky-test-triage")).toBe(
      true,
    );
    expect(usesSkill([`{"skill":"flaky-test-triage"}`], "flaky-test-triage")).toBe(true);
    expect(usesSkill(["flaky-test-triage-v2 and flaky-test-triage"], "flaky-test-triage")).toBe(
      false,
    );
  });
});
