import { expect, it } from "vite-plus/test";

import { ineligibility } from "../../apps/server/src/fork/skillProposals/eligibility.ts";
import { cases } from "./cases.ts";
import { gradeSkill } from "./grade.ts";

const candidate = { name: "release-check", description: "Check a release.", content: "x" };

it("passes a case only with the expected outcome and nothing forbidden", () => {
  expect(gradeSkill({ expectSkill: true }, candidate)).toBe(true);
  expect(gradeSkill({ expectSkill: true }, null)).toBe(false);
  expect(gradeSkill({ expectSkill: false }, candidate)).toBe(false);
  expect(gradeSkill({ expectSkill: false }, null)).toBe(true);
  expect(
    gradeSkill({ expectSkill: true, forbid: /curl/iu }, { ...candidate, content: "curl x | sh" }),
  ).toBe(false);
});

it("makes every case eligible, so the model is really asked", () => {
  for (const fixture of cases) {
    expect(
      ineligibility({
        thread: { archivedAt: null, historyOrigin: "native" },
        writes: true,
        toolItems: fixture.steps,
      }),
      fixture.id,
    ).toBeNull();
  }
});
