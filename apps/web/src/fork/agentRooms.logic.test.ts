import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  bindCandidates,
  isSpecialistName,
  roomRevision,
  suggestSpecialistName,
} from "./agentRooms.logic";

const env = EnvironmentId.make("env");
const shell = (
  id: string,
  options: {
    projectId?: string;
    archived?: boolean;
    sideChat?: boolean;
    status?: string;
    latestRunId?: string;
  } = {},
) =>
  ({
    environmentId: env,
    id: ThreadId.make(id),
    projectId: ProjectId.make(options.projectId ?? "project"),
    title: id,
    archivedAt: options.archived ? "2026-11-28T00:00:00.000Z" : null,
    runtime: options.status === undefined ? null : { status: options.status, activeRunId: "run" },
    latestRun: options.latestRunId === undefined ? null : { runId: options.latestRunId },
    lineage: { sideChat: options.sideChat === true },
  }) as never;

const room = scopeThreadRef(env, ThreadId.make("room"));
const coder = { name: "coder", threadId: ThreadId.make("coder") };

describe("agent room logic", () => {
  it("changes the revision when any member starts or ends a run, and only then", () => {
    const before = roomRevision([shell("room"), shell("coder"), shell("other")], room, [coder]);
    expect(
      roomRevision([shell("room"), shell("coder"), shell("other", { status: "running" })], room, [
        coder,
      ]),
    ).toBe(before);
    expect(
      roomRevision(
        [shell("room"), shell("coder", { latestRunId: "run-2" }), shell("other")],
        room,
        [coder],
      ),
    ).not.toBe(before);
  });

  it("offers open threads of the room's project that are not in it yet", () => {
    const candidates = bindCandidates(
      [
        shell("room"),
        shell("coder"),
        shell("reviewer"),
        shell("elsewhere", { projectId: "other" }),
        shell("archived", { archived: true }),
        shell("aside", { sideChat: true }),
      ],
      room,
      [coder],
    );
    expect(candidates.map((candidate) => (candidate as { id: string }).id)).toEqual(["reviewer"]);
  });

  it("checks names as the server does and suggests one from the title", () => {
    expect(isSpecialistName("coder")).toBe(true);
    expect(isSpecialistName("orchestrator")).toBe(false);
    expect(isSpecialistName("Coder")).toBe(false);
    expect(isSpecialistName("2fast")).toBe(false);
    expect(suggestSpecialistName("Reviewer: check the PR")).toBe("reviewer");
    expect(suggestSpecialistName("Orchestrator thread")).toBe("");
    expect(suggestSpecialistName("42")).toBe("");
  });
});
