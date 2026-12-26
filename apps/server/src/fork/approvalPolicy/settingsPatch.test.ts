import { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

const decodeSettings = Schema.decodeSync(ServerSettings);
const decodePatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const apply = (settings: ServerSettings, approvalPolicy: unknown) =>
  applyServerSettingsPatch(settings, decodePatch({ cmdeck: { approvalPolicy } }));

describe("approval policy settings patch", () => {
  const saved = decodeSettings({
    cmdeck: {
      approvalPolicy: {
        protectedPaths: ["~/.aws"],
        denyCommands: ["sudo"],
        denyTools: ["WebFetch"],
        denyWritesOutsideWorkspace: true,
      },
    },
  });

  it("changes only the rule a patch names", () => {
    expect(apply(saved, { denyTools: [] }).cmdeck.approvalPolicy).toEqual({
      ...saved.cmdeck.approvalPolicy,
      denyTools: [],
    });
  });

  it("keeps both edits when two controls save from the same stale view", () => {
    const afterList = apply(saved, { protectedPaths: ["~/.aws", "~/.ssh"] });
    const afterToggle = apply(afterList, { denyWritesOutsideWorkspace: false });
    expect(afterToggle.cmdeck.approvalPolicy).toEqual({
      ...saved.cmdeck.approvalPolicy,
      protectedPaths: ["~/.aws", "~/.ssh"],
      denyWritesOutsideWorkspace: false,
    });
  });
});
