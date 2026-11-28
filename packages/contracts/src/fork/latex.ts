import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString } from "../baseSchemas.ts";

const LATEX_PATH_MAX_LENGTH = 1_024;

/** Tectonic is preferred; pdflatex is the fallback. Both are found on the server's PATH. */
export const LatexCompilerName = Schema.Literals(["tectonic", "pdflatex"]);
export type LatexCompilerName = typeof LatexCompilerName.Type;

/** Null when the server has neither compiler, which hides the Compile PDF action. */
export const LatexStatus = Schema.Struct({ compiler: Schema.NullOr(LatexCompilerName) });
export type LatexStatus = typeof LatexStatus.Type;

export const LatexCompileInput = Schema.Struct({
  /** The workspace the file belongs to: a project folder or a thread's worktree. */
  cwd: TrimmedNonEmptyString,
  /** The `.tex` file, relative to `cwd`. */
  relativePath: Schema.NonEmptyString.check(Schema.isMaxLength(LATEX_PATH_MAX_LENGTH)),
  /** The thread the file is open in, so a sandboxed thread's files are not compiled on the host. */
  threadId: Schema.optionalKey(ThreadId),
});
export type LatexCompileInput = typeof LatexCompileInput.Type;

export const LatexDiagnosticLevel = Schema.Literals(["error", "warning", "typesetting"]);
export type LatexDiagnosticLevel = typeof LatexDiagnosticLevel.Type;

export const LatexDiagnostic = Schema.Struct({
  level: LatexDiagnosticLevel,
  message: Schema.String,
  line: Schema.NullOr(Schema.Number),
  file: Schema.NullOr(Schema.String),
});
export type LatexDiagnostic = typeof LatexDiagnostic.Type;

export const LatexCompileResult = Schema.Struct({
  ok: Schema.Boolean,
  compiler: LatexCompilerName,
  /** The PDF beside the `.tex` file, relative to `cwd`; null when no PDF was written. */
  pdfPath: Schema.NullOr(Schema.String),
  diagnostics: Schema.Array(LatexDiagnostic),
  /** The tail of the compiler's output. */
  log: Schema.String,
  timedOut: Schema.Boolean,
});
export type LatexCompileResult = typeof LatexCompileResult.Type;

export class LatexError extends Schema.TaggedError<LatexError>()("LatexError", {
  detail: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}
