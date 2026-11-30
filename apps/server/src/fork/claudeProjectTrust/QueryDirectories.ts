import type { Options as ClaudeQueryOptions } from "@anthropic-ai/claude-agent-sdk";

type DirectoryOptions = Pick<
  ClaudeQueryOptions,
  "additionalDirectories" | "cwd" | "projectConfigRoot" | "settings"
>;

/**
 * Claude Code loads the `.claude` skills, commands and agents of every `--add-dir` folder, which
 * trust does not cover. Other folders go in the flag settings' `permissions.additionalDirectories`
 * (loads none); with the substitute, the session's folder (already the working one) is not added.
 */
export const withoutProjectAddDirs = <Options extends DirectoryOptions>(
  options: Options,
  extraRoots: ReadonlyArray<string>,
): Options => {
  const project = new Set([
    ...(options.cwd === undefined || options.projectConfigRoot === undefined ? [] : [options.cwd]),
    ...extraRoots,
  ]);
  if (project.size === 0) return options;
  const { additionalDirectories: listed = [], settings, ...rest } = options;
  const additionalDirectories = listed.filter((directory) => !project.has(directory));
  // shortcut: a `--settings` file path takes no extra keys, so those sessions ask before touching
  // the other folders; read and merge the file if a user needs both.
  const granted =
    extraRoots.length === 0 || typeof settings === "string"
      ? settings
      : {
          ...settings,
          permissions: {
            ...settings?.permissions,
            additionalDirectories: [
              ...(settings?.permissions?.additionalDirectories ?? []),
              ...extraRoots,
            ],
          },
        };
  return {
    ...rest,
    ...(additionalDirectories.length === 0 ? {} : { additionalDirectories }),
    ...(granted === undefined ? {} : { settings: granted }),
  } as Options;
};
