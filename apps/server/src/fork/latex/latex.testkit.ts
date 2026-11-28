import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { CommandResolutionCache } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as KnownWorkspaces from "../../workspace/KnownWorkspaces.ts";
import * as WorkspacePaths from "../../workspace/WorkspacePaths.ts";
import * as LatexCompiler from "./LatexCompiler.ts";

/** The real compiler service over a fake runner and the given PATH; every folder is a known workspace, no sandbox. */
export const layerLatexTest = (runner: ProcessRunner.ProcessRunner["Service"], path: string) =>
  LatexCompiler.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ProcessRunner.ProcessRunner, runner),
        Layer.mock(KnownWorkspaces.KnownWorkspaces)({ assertContains: () => Effect.void }),
        Layer.mock(ProjectStore.ProjectStoreV2)({}),
        WorkspacePaths.layer,
        Layer.succeed(CommandResolutionCache, new Map()),
        Layer.succeed(HostProcess.Environment, { PATH: path }),
      ),
    ),
    Layer.provideMerge(NodeServices.layer),
  );
