import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";

/**
 * Checked inside the definitions' save lock: a save meant to replace the text `replacing` (a
 * reviewed preset update) is refused once the file holds anything else, so a concurrent edit is
 * kept instead of overwritten.
 */
export const replacedMeanwhile = (
  fileSystem: FileSystem.FileSystem,
  file: string,
  name: string,
  replacing: string | undefined,
) =>
  replacing === undefined
    ? Effect.undefined
    : fileSystem.readFileString(file).pipe(
        Effect.orElseSucceed(() => undefined),
        Effect.map((current) =>
          current === replacing
            ? undefined
            : {
                message: `${name} changed after it was shown, so it was not replaced. Review it again.`,
              },
        ),
      );
