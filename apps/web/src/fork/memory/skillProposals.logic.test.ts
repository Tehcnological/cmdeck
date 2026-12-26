import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type DecisionsStatus,
  type SkillProposal,
  SkillProposalsError,
} from "@t3tools/contracts/fork";
import { describe, expect, it } from "vite-plus/test";

import { lessonChoice } from "./lessons.logic";
import { groupSkillProposals, skillFailure } from "./skillProposals.logic";

const proposal = (id: string, status: SkillProposal["status"]): SkillProposal => ({
  id,
  projectId: ProjectId.make("p"),
  threadId: ThreadId.make("t"),
  name: `skill-${id}`,
  description: "Do a thing.",
  content: "---\n---\n",
  status,
  createdAt: "2026-11-28T00:00:00.000Z",
  target: null,
  path: null,
  lastUsedAt: null,
});

describe("groupSkillProposals", () => {
  it("splits pending from the skills CMDeck wrote and the rejected ones", () => {
    const groups = groupSkillProposals({
      proposals: [
        proposal("a", "pending"),
        proposal("b", "installed"),
        proposal("c", "archived"),
        proposal("d", "rejected"),
      ],
      targets: [],
    });
    expect(groups.pending.map(({ id }) => id)).toEqual(["a"]);
    expect(groups.written.map(({ id }) => id)).toEqual(["b", "c"]);
    expect(groups.rejected.map(({ id }) => id)).toEqual(["d"]);
    expect(groupSkillProposals(null)).toEqual({ pending: [], written: [], rejected: [] });
  });
});

describe("skillFailure", () => {
  it("tells a same-name conflict from any other failure", () => {
    expect(skillFailure(new SkillProposalsError({ detail: "taken", exists: true }))).toEqual({
      message: "taken",
      exists: true,
    });
    expect(skillFailure(new Error("nope"))).toEqual({ message: "nope", exists: false });
  });
});

describe("lessonChoice for skill proposals", () => {
  it("reads the skillProposals consent, not the lessons one", () => {
    const status = {
      model: null,
      consents: [
        {
          point: "lessons",
          projectId: ProjectId.make("p"),
          source: "remote",
          grantedAt: "2026-11-28T00:00:00.000Z",
        },
      ],
    } as unknown as DecisionsStatus;
    expect(lessonChoice(status, ProjectId.make("p"))).toBe("remote");
    expect(lessonChoice(status, ProjectId.make("p"), "skillProposals")).toBe("off");
  });
});
