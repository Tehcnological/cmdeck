import { assert, describe, it } from "@effect/vitest";
import { ClaudeSettings, ProviderInstanceId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import * as ClaudeAdapterV2 from "../../orchestration-v2/Adapters/ClaudeAdapterV2.ts";

const decodeSettings = Schema.decodeSync(ClaudeSettings);

const options = (input: {
  readonly projectConfigRoot?: string;
  readonly sdkSettings?: string;
  readonly launchArgs?: string;
}) =>
  ClaudeAdapterV2.makeClaudeQueryOptions({
    modelSelection: {
      instanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
      model: "claude-sonnet-4-6",
    },
    nativeThreadId: "native-directories",
    resume: false,
    cwd: "/workspace",
    workspace: {
      folders: [{ name: "api", path: "/repos/api", isGitRepository: true }],
      extraRoots: ["/repos/api"],
    },
    attachmentsDir: "/attachments",
    settings: decodeSettings({ launchArgs: input.launchArgs ?? "" }),
    ...(input.sdkSettings === undefined ? {} : { sdkSettings: input.sdkSettings }),
    ...(input.projectConfigRoot === undefined
      ? {}
      : { projectConfigRoot: input.projectConfigRoot }),
  });

const grantedBySettings = (query: ReturnType<typeof options>) =>
  typeof query.settings === "object" ? query.settings.permissions?.additionalDirectories : null;

// Claude Code loads the `.claude` skills, commands and agents of every --add-dir folder.
describe("the project's folders reach Claude Code without --add-dir", () => {
  it("with the substitute config root, neither the folder nor the others are added", () => {
    const query = options({ projectConfigRoot: "/config", launchArgs: "--add-dir /shared" });
    assert.strictEqual(query.cwd, "/workspace");
    assert.strictEqual(query.projectConfigRoot, "/config");
    assert.deepEqual(query.additionalDirectories, ["/attachments", "/shared"]);
    assert.deepEqual(grantedBySettings(query), ["/repos/api"]);
  });

  it("a trusted session keeps its folder and still reaches the others through settings", () => {
    const query = options({});
    assert.deepEqual(query.additionalDirectories, ["/workspace", "/attachments"]);
    assert.deepEqual(grantedBySettings(query), ["/repos/api"]);
  });

  it("a settings file path is passed as it is, and the other folders are not added", () => {
    const query = options({ projectConfigRoot: "/config", sdkSettings: "/etc/claude.json" });
    assert.strictEqual(query.settings, "/etc/claude.json");
    assert.deepEqual(query.additionalDirectories, ["/attachments"]);
  });
});
