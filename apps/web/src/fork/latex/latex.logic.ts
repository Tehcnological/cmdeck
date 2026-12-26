import type {
  LatexCompileResult,
  LatexCompilerName,
  LatexDiagnostic,
} from "@t3tools/contracts/fork";

export const isTexPath = (path: string | null): path is string =>
  path !== null && /\.tex$/i.test(path);

/** The action shows only for a workspace `.tex` file, on a server with a compiler, for a writer. */
export const showsCompileAction = (input: {
  readonly relativePath: string | null;
  readonly compiler: LatexCompilerName | null | undefined;
  readonly canWrite: boolean;
}) => isTexPath(input.relativePath) && input.compiler != null && input.canWrite;

/** The editor saves after a debounce; compiling before that lands would build the old contents. */
export const compileBlocked = (input: {
  readonly running: boolean;
  readonly savePending: boolean;
}) => input.running || input.savePending;

/** `file:line: message`, with what the compiler did not say left out. */
export function diagnosticText(diagnostic: LatexDiagnostic): string {
  const where = [diagnostic.file, diagnostic.line].filter((part) => part !== null).join(":");
  return where === "" ? diagnostic.message : `${where}: ${diagnostic.message}`;
}

const LEVEL_ORDER = { error: 0, warning: 1, typesetting: 2 } as const;

/**
 * What a failed compile shows: errors first, then warnings. Box hints only help once it builds, so
 * they are left out. When nothing parsed, the log's last lines stand in.
 */
export function failureLines(result: LatexCompileResult, max = 20): Array<string> {
  const parsed = result.diagnostics
    .filter((diagnostic) => diagnostic.level !== "typesetting")
    .toSorted((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level])
    .map(diagnosticText);
  if (parsed.length > 0) return parsed.slice(0, max);
  return result.log
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line !== "")
    .slice(-max);
}
