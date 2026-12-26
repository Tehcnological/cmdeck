import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { hasOwnChoice, lessonChoice, lessonProjects, lessonsModelNote } from "./lessons.logic";

const app = ProjectId.make("project-app");
const other = ProjectId.make("project-other");
const status = {
  model: { instanceId: ProviderInstanceId.make("local-gen"), model: "qwen3", local: true },
  consents: [
    { point: "lessons", projectId: app, source: "remote", grantedAt: "2026-11-28T00:00:00.000Z" },
    {
      point: "memoryNarrowing",
      projectId: other,
      source: "local",
      grantedAt: "2026-11-28T00:00:00.000Z",
    },
  ],
} as const;

describe("lessons settings", () => {
  it("shows a project's lessons consent, and off for any other point's consent", () => {
    expect(lessonChoice(status, app)).toBe("remote");
    expect(lessonChoice(status, other)).toBe("off");
    expect(lessonChoice(null, app)).toBe("off");
  });

  it("defaults a project with no choice to Local model only while the model is local", () => {
    const current = { ...status, optOuts: [{ point: "lessons", projectId: app }] } as const;
    expect(lessonChoice(current, other)).toBe("local");
    expect(lessonChoice(current, other, "skillProposals")).toBe("local");
    // An explicit Off wins, and a remote model is never a default.
    expect(lessonChoice(current, app)).toBe("off");
    const remote = { ...current, model: { ...status.model, local: false } };
    expect(lessonChoice(remote, other)).toBe("off");
    expect(lessonChoice({ ...status, model: null, optOuts: [] }, other)).toBe("off");
  });

  it("says when no model, or only a model off this network, can read the chats", () => {
    expect(lessonsModelNote(status)).toBeNull();
    expect(lessonsModelNote({ ...status, model: null })).toBe("none");
    expect(lessonsModelNote({ ...status, model: { ...status.model, local: false } })).toBe(
      "remote",
    );
  });

  it("lists this environment's real projects by title", () => {
    const here = EnvironmentId.make("here");
    const there = EnvironmentId.make("there");
    const projects = [
      { id: other, title: "zeta", environmentId: here },
      { id: app, title: "alpha", environmentId: here },
      {
        id: ProjectId.make("scratch"),
        title: "Scratch",
        environmentId: here,
        isScratch: true as const,
      },
      { id: ProjectId.make("remote"), title: "beta", environmentId: there },
    ];
    expect(lessonProjects(projects, here).map((project) => project.title)).toEqual([
      "alpha",
      "zeta",
    ]);
  });

  it("resolves a consent question for a project like the server: own choice, then all projects", () => {
    const grantedAt = "2026-12-01T00:00:00.000Z";
    const third = ProjectId.make("project-third");
    const consents = {
      ...status,
      consents: [
        { point: "modelRouting", projectId: null, source: "local", grantedAt },
        { point: "modelRouting", projectId: other, source: "remote", grantedAt },
      ],
      optOuts: [{ point: "modelRouting", projectId: app }],
    } as const;
    // All projects is Local; a project's Any model and Off both win over it.
    expect(lessonChoice(consents, null, "modelRouting")).toBe("local");
    expect(lessonChoice(consents, third, "modelRouting")).toBe("local");
    expect(lessonChoice(consents, other, "modelRouting")).toBe("remote");
    expect(lessonChoice(consents, app, "modelRouting")).toBe("off");
    // These questions have no local default, and only explicit choices can be withdrawn.
    expect(lessonChoice(consents, third, "memoryNarrowing")).toBe("off");
    expect(hasOwnChoice(consents, "modelRouting", app)).toBe(true);
    expect(hasOwnChoice(consents, "modelRouting", other)).toBe(true);
    expect(hasOwnChoice(consents, "modelRouting", third)).toBe(false);
    expect(hasOwnChoice(null, "modelRouting", app)).toBe(false);
  });
});
