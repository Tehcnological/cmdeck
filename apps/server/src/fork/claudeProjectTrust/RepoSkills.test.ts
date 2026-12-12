// oxlint-disable effecttsgo/node-builtin-import -- the fixture sets and reads file mtimes directly.
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as RepoSkills from "./RepoSkills.ts";

it.layer(NodeServices.layer)("RepoSkills", (it) => {
  it.effect("a file unchanged since the last read is not read again", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fileSystem.realPath(
        yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-repo-skills-" }),
      );
      const skill = path.join(cwd, ".claude", "skills", "release");
      yield* fileSystem.makeDirectory(skill, { recursive: true });
      yield* fileSystem.writeFileString(path.join(skill, "SKILL.md"), "Ship it.\n");
      yield* fileSystem.writeFileString(path.join(skill, "data.bin"), "first\n");
      const opened: Array<string> = [];
      const counting: FileSystem.FileSystem = {
        ...fileSystem,
        open: (file, options) => {
          opened.push(path.basename(file));
          return fileSystem.open(file, options);
        },
      };
      const reads = () => opened.filter((file) => file === "data.bin").length;

      const first = yield* RepoSkills.read(counting, path, cwd);
      const again = yield* RepoSkills.read(counting, path, cwd);
      assert.strictEqual(reads(), 1);
      assert.deepEqual(again.hashes, first.hashes);

      yield* fileSystem.writeFileString(path.join(skill, "data.bin"), "second, longer\n");
      const changed = yield* RepoSkills.read(counting, path, cwd);
      assert.strictEqual(reads(), 2);
      assert.notDeepEqual(changed.hashes, first.hashes);
    }),
  );

  it.effect("a file rewritten in place with its old size and mtime is read again", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fileSystem.realPath(
        yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-repo-skills-" }),
      );
      const skill = path.join(cwd, ".claude", "skills", "release");
      const data = path.join(skill, "data.bin");
      yield* fileSystem.makeDirectory(skill, { recursive: true });
      yield* fileSystem.writeFileString(path.join(skill, "SKILL.md"), "Ship it.\n");
      yield* fileSystem.writeFileString(data, "first\n");
      // A whole second, so setting it again gives the same mtime to the nanosecond.
      const stamp = 1_577_836_800;
      NodeFS.utimesSync(data, stamp, stamp);
      const first = yield* RepoSkills.read(fileSystem, path, cwd);
      const before = NodeFS.statSync(data, { bigint: true });
      // The rewrite must land on a later tick of the file system's clock than the first write.
      for (let tries = 0; tries < 100_000; tries += 1) {
        NodeFS.writeFileSync(data, "other\n");
        NodeFS.utimesSync(data, stamp, stamp);
        if (NodeFS.statSync(data, { bigint: true }).ctimeNs !== before.ctimeNs) break;
      }
      const after = NodeFS.statSync(data, { bigint: true });
      assert.strictEqual(after.size, before.size);
      assert.strictEqual(after.mtimeNs, before.mtimeNs);
      const changed = yield* RepoSkills.read(fileSystem, path, cwd);
      assert.notDeepEqual(changed.hashes, first.hashes);
    }),
  );
});
