import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { posixLauncherScript } from "../cloud/pinnedRuntime.ts";
import { removeWindowsPosixLauncher, writeWindowsPosixLauncher } from "./windowsPosixLauncher.ts";

it.layer(NodeServices.layer)("Windows sh launcher beside a t3.cmd", (it) => {
  it.effect("writes, refreshes and removes only its own", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const versionsDir = path.join(root, "runtime", "versions");
      const cmd = path.join(root, "bin", "t3.cmd");
      const launcher = path.join(root, "bin", "t3");
      yield* fs.makeDirectory(path.dirname(cmd), { recursive: true });
      const exe = (version: string) => path.join(versionsDir, version, "t3.exe");
      const script = (version: string) => posixLauncherScript(exe(version).replaceAll("\\", "/"));

      yield* writeWindowsPosixLauncher(cmd, exe("1.0.0"), versionsDir);
      assert.equal(yield* fs.readFileString(launcher), script("1.0.0"));
      yield* writeWindowsPosixLauncher(cmd, exe("2.0.0"), versionsDir);
      assert.equal(yield* fs.readFileString(launcher), script("2.0.0"));
      yield* removeWindowsPosixLauncher(cmd, versionsDir);
      assert.isFalse(yield* fs.exists(launcher));

      // Another program's `t3`, or one into another home, stays.
      for (const theirs of ["#!/bin/sh\necho mine\n", posixLauncherScript("/elsewhere/t3.exe")]) {
        yield* fs.writeFileString(launcher, theirs);
        yield* writeWindowsPosixLauncher(cmd, exe("2.0.0"), versionsDir);
        yield* removeWindowsPosixLauncher(cmd, versionsDir);
        assert.equal(yield* fs.readFileString(launcher), theirs);
      }

      // Only a `.cmd` has a launcher beside it.
      yield* removeWindowsPosixLauncher(launcher, versionsDir);
      assert.isTrue(yield* fs.exists(launcher));
    }).pipe(Effect.scoped),
  );
});
