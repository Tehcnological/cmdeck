import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { setWindowsPath } from "@t3tools/shared/shell";

import {
  mergeProviderInstanceEnvironment,
  TELEMETRY_OPT_OUT_ENV,
  withVendorCliInstallPath,
} from "./instanceEnvironment.ts";

// Effect's spawner extends the real process.env, so these cases set it and return what was there.
function replaceServerEnv(values: Record<string, string | undefined>) {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return previous;
}

describe("mergeProviderInstanceEnvironment", () => {
  it.effect.each([{ value: "~/.account", tail: ".account" }])(
    "expands configured provider homes set to $value",
    ({ value, tail }) =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const baseEnv = {
          CODEX_HOME: "~/.inherited-codex",
          CLAUDE_CONFIG_DIR: "~/.inherited-claude",
          GROK_HOME: "~/.inherited-grok",
        };
        const environment = yield* mergeProviderInstanceEnvironment(
          [
            { name: "CODEX_HOME", value, sensitive: false },
            { name: "CLAUDE_CONFIG_DIR", value, sensitive: false },
            { name: "GROK_HOME", value, sensitive: false },
            { name: "CUSTOM_VALUE", value, sensitive: false },
          ],
          baseEnv,
        );

        expect(environment).toEqual({
          ...TELEMETRY_OPT_OUT_ENV,
          CODEX_HOME: path.join("/home/ada", tail),
          CLAUDE_CONFIG_DIR: path.join("/home/ada", tail),
          GROK_HOME: path.join("/home/ada", tail),
          CUSTOM_VALUE: value,
        });
        expect(baseEnv).toEqual({
          CODEX_HOME: "~/.inherited-codex",
          CLAUDE_CONFIG_DIR: "~/.inherited-claude",
          GROK_HOME: "~/.inherited-grok",
        });
      }).pipe(
        Effect.provideService(HostProcess.HomeDirectory, "/home/ada"),
        Effect.provide(NodeServices.layer),
      ),
  );

  it.effect(
    "overrides inherited environment values, preserves empty strings and drops unresolved secrets",
    () =>
      Effect.gen(function* () {
        expect(
          yield* mergeProviderInstanceEnvironment(
            [
              { name: "OPENROUTER_API_KEY", value: "sk-or-test", sensitive: true },
              { name: "ANTHROPIC_API_KEY", value: "", sensitive: false },
              {
                name: "OPENAI_API_KEY",
                value: {
                  provider: SecretProviderId.make("personal"),
                  reference: "op://Private/OpenAI/credential",
                },
                sensitive: true,
              },
            ],
            { ANTHROPIC_API_KEY: "inherited", OPENAI_API_KEY: "inherited", PATH: "/bin" },
          ),
        ).toEqual({
          ...TELEMETRY_OPT_OUT_ENV,
          OPENROUTER_API_KEY: "sk-or-test",
          ANTHROPIC_API_KEY: "",
          PATH: "/bin",
        });
      }),
  );

  const appDir = "/tmp/.mount_T3-CodXXXX";
  const systemLibraryPath = "/home/ada/lib:/home/ada/.local/lib";
  it.effect.each([
    {
      label: "without configured variables",
      environment: undefined,
      libraryPath: `${appDir}/usr/lib;${systemLibraryPath}`,
      keptLibraryPath: systemLibraryPath,
    },
    {
      label: "alongside configured variables",
      environment: [{ name: "CUSTOM_VALUE", value: "set", sensitive: false }],
      libraryPath: `${appDir}/usr/lib;${systemLibraryPath}`,
      keptLibraryPath: systemLibraryPath,
    },
  ])(
    "drops the AppImage runtime from the inherited environment $label",
    ({ environment, libraryPath, keptLibraryPath }) =>
      Effect.gen(function* () {
        const merged = yield* mergeProviderInstanceEnvironment(environment, {
          APPIMAGE: "/home/ada/T3-Code.AppImage",
          APPDIR: appDir,
          ARGV0: "/home/ada/T3-Code.AppImage",
          OWD: "/home/ada",
          PATH: `${appDir}:${appDir}/usr/sbin::/usr/bin`,
          LD_LIBRARY_PATH: libraryPath,
          XDG_DATA_DIRS: `${appDir}/usr/share/:/usr/share`,
          GSETTINGS_SCHEMA_DIR: `${appDir}/usr/share/glib-2.0/schemas`,
        });

        expect(merged).toEqual({
          ...TELEMETRY_OPT_OUT_ENV,
          PATH: ":/usr/bin",
          LD_LIBRARY_PATH: keptLibraryPath,
          XDG_DATA_DIRS: "/usr/share",
          ...(environment ? { CUSTOM_VALUE: "set" } : {}),
        });
      }),
  );

  it.live("keeps the AppImage runtime out of a spawn that extends the server's environment", () =>
    Effect.gen(function* () {
      const runtime = {
        APPIMAGE: "/home/ada/T3-Code.AppImage",
        APPDIR: appDir,
        ARGV0: "/home/ada/T3-Code.AppImage",
        OWD: "/home/ada",
        LD_LIBRARY_PATH: `${appDir}/usr/lib`,
      };
      const keys = Object.keys(runtime);
      yield* Effect.acquireRelease(
        Effect.sync(() => replaceServerEnv(runtime)),
        (previous) => Effect.sync(() => replaceServerEnv(previous)),
      );
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const seen = yield* spawner.string(
        ChildProcess.make(
          process.execPath,
          [
            "-e",
            `process.stdout.write(JSON.stringify(${JSON.stringify(keys)}.filter((key) => key in process.env)))`,
          ],
          { env: yield* mergeProviderInstanceEnvironment(undefined), extendEnv: true },
        ),
      );

      expect(JSON.parse(seen)).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("replaces every inherited spelling of a name on Windows, and only there", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const merge = (platform: NodeJS.Platform) =>
        mergeProviderInstanceEnvironment(
          [{ name: "Https_Proxy", value: "http://gateway", sensitive: false }],
          { HTTPS_PROXY: "http://mine", PATH: "/bin" },
        ).pipe(Effect.provideService(HostProcess.Platform, platform));
      // A home variable in another spelling is still expanded.
      expect(
        yield* mergeProviderInstanceEnvironment(
          [{ name: "Codex_Home", value: "~/corp", sensitive: false }],
          {},
        ).pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provideService(HostProcess.HomeDirectory, "/home/ada"),
        ),
      ).toEqual({ ...TELEMETRY_OPT_OUT_ENV, CODEX_HOME: path.join("/home/ada", "corp") });
      // Other spellings become undefined, so the configured value wins where a spawn merges the parent back.
      expect(yield* merge("win32")).toEqual({
        ...TELEMETRY_OPT_OUT_ENV,
        HTTPS_PROXY: "http://gateway",
        PATH: "/bin",
      });
      expect(yield* merge("linux")).toEqual({
        ...TELEMETRY_OPT_OUT_ENV,
        HTTPS_PROXY: "http://mine",
        Https_Proxy: "http://gateway",
        PATH: "/bin",
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  describe("AWS variables", () => {
    const inherited = {
      AWS_PROFILE: "admin",
      aws_profile: "admin-lower",
      AWS_SECRET_ACCESS_KEY: "secret",
      AWS_BEARER_TOKEN_BEDROCK: "bearer",
      CLAUDE_CODE_USE_BEDROCK: "1",
      PATH: "/bin",
    };
    // What a spawn that extends the parent environment would pass on.
    const spawned = (env: NodeJS.ProcessEnv) =>
      Object.fromEntries(
        Object.entries({ ...inherited, ...env }).filter(([, value]) => value !== undefined),
      );

    it.effect.each(["linux", "win32"] as const)(
      "drops inherited AWS variables, in any casing, from an instance that declares none on %s",
      (platform) =>
        Effect.gen(function* () {
          for (const environment of [
            undefined,
            [{ name: "CUSTOM_VALUE", value: "set", sensitive: false }],
          ]) {
            const merged = yield* mergeProviderInstanceEnvironment(environment, inherited);
            expect(spawned(merged)).toEqual({
              ...TELEMETRY_OPT_OUT_ENV,
              CLAUDE_CODE_USE_BEDROCK: "1",
              PATH: "/bin",
              ...(environment ? { CUSTOM_VALUE: "set" } : {}),
            });
          }
        }).pipe(Effect.provideService(HostProcess.Platform, platform)),
    );

    it.effect.each(["linux", "win32"] as const)(
      "gives a Bedrock instance exactly its declared AWS variables on %s",
      (platform) =>
        Effect.gen(function* () {
          const merged = yield* mergeProviderInstanceEnvironment(
            [
              { name: "AWS_PROFILE", value: "bedrock", sensitive: false },
              { name: "AWS_REGION", value: "us-west-2", sensitive: false },
            ],
            inherited,
          );
          const aws = Object.entries(spawned(merged)).filter(([name]) =>
            name.toUpperCase().startsWith("AWS_"),
          );
          expect(Object.fromEntries(aws)).toEqual({
            AWS_PROFILE: "bedrock",
            AWS_REGION: "us-west-2",
          });
          expect(spawned(merged)).toMatchObject({ CLAUDE_CODE_USE_BEDROCK: "1", PATH: "/bin" });
        }).pipe(Effect.provideService(HostProcess.Platform, platform)),
    );
  });

  it.effect.each([
    { label: "process.env", baseEnv: undefined },
    { label: "a passed base environment", baseEnv: { PATH: "/bin" } },
  ])("opts provider subprocesses out of telemetry with $label", ({ baseEnv }) =>
    Effect.gen(function* () {
      const env = yield* mergeProviderInstanceEnvironment(undefined, baseEnv);
      expect(env).toMatchObject({
        DO_NOT_TRACK: "1",
        DISABLE_TELEMETRY: "1",
        DISABLE_ERROR_REPORTING: "1",
        OPENCODE_DISABLE_TELEMETRY: "1",
        DISABLE_AUTOUPDATER: "1",
        DISABLE_BUG_COMMAND: "1",
      });
      // regression: #432 Claude Code skips its usage fetch when nonessential traffic is off
      expect(env).not.toHaveProperty("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC");
    }),
  );

  it.effect("lets the user's own environment turn telemetry back on", () =>
    Effect.gen(function* () {
      const env = yield* mergeProviderInstanceEnvironment(undefined, { DO_NOT_TRACK: "0" });
      expect(env.DO_NOT_TRACK).toBe("0");
    }),
  );

  it.effect.each([
    { label: "follows the host's PATH", name: "GITLAB_HOST", expected: "C:\\Windows;C:\\glab" },
    { label: "keeps the instance's own PATH", name: "Path", expected: "configured" },
  ])("$label when a CLI is installed on Windows after launch", ({ name, expected }) =>
    Effect.gen(function* () {
      const host: NodeJS.ProcessEnv = { Path: "C:\\Windows" };
      const merged = yield* mergeProviderInstanceEnvironment(
        [{ name, value: "configured", sensitive: false }],
        host,
      );
      setWindowsPath(host, "C:\\Windows;C:\\glab");
      const paths = Object.entries({ ...merged }).filter(([key]) => key.toUpperCase() === "PATH");
      expect(paths.map(([, value]) => value)).toEqual([expected]);
    }).pipe(Effect.provideService(HostProcess.Platform, "win32")),
  );
});

describe("withVendorCliInstallPath", () => {
  it.effect.each([
    {
      label: "appends them after the user's entries",
      path: "/usr/bin",
      expected: "/usr/bin:/home/ada/.local/bin",
    },
    {
      label: "keeps an entry the user already has",
      path: "/home/ada/.local/bin/:/usr/bin",
      expected: "/home/ada/.local/bin/:/usr/bin",
    },
    // An empty POSIX PATH entry means the working directory, so it stays.
    { label: "keeps an empty PATH entry", path: "", expected: ":/home/ada/.local/bin" },
    {
      label: "follows the instance's HOME, where its installer writes",
      path: "/usr/bin",
      home: "/srv/work",
      expected: "/usr/bin:/srv/work/.local/bin",
    },
  ])("puts vendor CLI install folders on PATH: $label", ({ path, home, expected }) =>
    Effect.gen(function* () {
      const env = home === undefined ? { PATH: path } : { PATH: path, HOME: home };
      expect((yield* withVendorCliInstallPath(env)).PATH).toBe(expected);
      // No PATH means the platform default; adding one would hide it.
      expect(yield* withVendorCliInstallPath({})).toEqual({});
    }).pipe(
      Effect.provideService(HostProcess.HomeDirectory, "/home/ada"),
      Effect.provideService(HostProcess.Platform, "linux"),
    ),
  );

  it.effect("puts each Windows vendor CLI install folder on the PATH spelling it finds", () =>
    Effect.gen(function* () {
      expect(
        yield* withVendorCliInstallPath({
          Path: "C:\\Windows;c:\\users\\ada\\.local\\bin",
          USERPROFILE: "C:\\Users\\ada",
          LOCALAPPDATA: "D:\\Local",
        }),
      ).toEqual({
        Path: "C:\\Windows;c:\\users\\ada\\.local\\bin;D:\\Local\\Programs\\OpenAI\\Codex\\bin;D:\\Local\\agy\\bin",
        USERPROFILE: "C:\\Users\\ada",
        LOCALAPPDATA: "D:\\Local",
      });
    }).pipe(Effect.provideService(HostProcess.Platform, "win32")),
  );
});
