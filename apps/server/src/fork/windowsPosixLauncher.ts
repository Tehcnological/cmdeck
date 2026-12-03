import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  isVersionExecutable,
  posixLauncherScript,
  readPosixLauncherTarget,
} from "../cloud/pinnedRuntime.ts";

/**
 * Git Bash and MSYS2 do not run a `.cmd` by its bare name, so a standalone `t3.cmd` or `cmdeck.cmd`
 * gets an extensionless sh launcher beside it, the way npm ships `foo` beside `foo.cmd`. Only an
 * absent one or an unedited one into this home's runtime/versions is ours to write or remove.
 */
const ownedBeside = Effect.fn("fork.windowsPosixLauncher.owned")(function* (
  cmdPath: string,
  versionsDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!/\.cmd$/i.test(cmdPath)) return undefined;
  const launcher = cmdPath.slice(0, -".cmd".length);
  const target = yield* readPosixLauncherTarget(launcher);
  if (target !== undefined) {
    return { launcher, exists: true, owned: isVersionExecutable(path, versionsDir, target) };
  }
  const exists = yield* fs.exists(launcher).pipe(Effect.orElseSucceed(() => true));
  return { launcher, exists, owned: !exists };
});

/** Best effort: the `.cmd` still runs from cmd and PowerShell without it. */
export const writeWindowsPosixLauncher = Effect.fn("fork.windowsPosixLauncher.write")(
  function* (cmdPath: string, executable: string, versionsDir: string) {
    const fs = yield* FileSystem.FileSystem;
    const beside = yield* ownedBeside(cmdPath, versionsDir);
    if (beside === undefined || !beside.owned) return;
    // sh takes `C:/x`; Cygwin warns on `C:\x`.
    const script = posixLauncherScript(executable.replaceAll("\\", "/"));
    yield* fs.writeFileString(beside.launcher, script, { mode: 0o755 });
  },
  Effect.orElseSucceed(() => undefined),
);

export const removeWindowsPosixLauncher = Effect.fn("fork.windowsPosixLauncher.remove")(
  function* (cmdPath: string, versionsDir: string) {
    const fs = yield* FileSystem.FileSystem;
    const beside = yield* ownedBeside(cmdPath, versionsDir);
    if (beside === undefined || !beside.exists || !beside.owned) return;
    yield* fs.remove(beside.launcher, { force: true });
  },
  Effect.orElseSucceed(() => undefined),
);
