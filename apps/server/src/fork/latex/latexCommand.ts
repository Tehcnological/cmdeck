// Ported from KiroCrew@b75544f0dbef43b7340800819b36ae6cf9fbc2bd src/kiro_crew/apps/builtins/papyrus/backend/latex.py (Apache-2.0).
// Changes: tectonic preferred, run with `--untrusted --only-cached`; output to a temporary folder;
// the parser also reads tectonic's `error:`/`warning:` prefixes and drive-letter paths.
import type { LatexCompilerName, LatexDiagnostic } from "@t3tools/contracts/fork";

/** Wall-clock ceiling for one compiler pass. A large thesis takes tens of seconds; past this it is stuck. */
export const COMPILE_PASS_TIMEOUT_SECONDS = 120;
export const BIBTEX_TIMEOUT_SECONDS = 60;
/** The tail of the output that is kept and parsed: errors are at the end, the banner at the start. */
export const MAX_LOG_CHARS = 20_000;
/** Extra pdflatex passes for reruns: a new contents list can shift pages and ask for one more. */
export const MAX_RERUNS = 3;
/** A broken preamble can print thousands of near-identical warnings; the list is for reading. */
const MAX_DIAGNOSTICS = 200;

/**
 * One compiler pass over `texName` (a file name in the working folder), writing into `outDir`.
 * Shell escape stays off: pdflatex gets `-no-shell-escape` explicitly, and tectonic only enables
 * it with `-Z shell-escape`, which `--untrusted` also refuses. `--only-cached` keeps tectonic from
 * downloading support files, so a compile never reaches the network. `--keep-logs` keeps the `.log`.
 */
export function compilerArgs(
  compiler: LatexCompilerName,
  texName: string,
  outDir: string,
): Array<string> {
  if (compiler === "tectonic") {
    return ["--untrusted", "--only-cached", "--keep-logs", "--outdir", outDir, "--", texName];
  }
  return [
    "-interaction=nonstopmode",
    "-no-shell-escape",
    "-file-line-error",
    "-output-directory",
    outDir,
    "--",
    texName,
  ];
}

/**
 * `openout_any`/`openin_any=p` override `texmf.cnf`: no absolute or `..` reads or writes outside the
 * folder or `TEXMFOUTPUT`, which `-no-shell-escape` does not stop (`\input{../../.aws/credentials}`).
 * kpathsea settings: they bind pdflatex and bibtex, not tectonic. `max_print_line` stops line wraps.
 */
export function compilerEnv(input: {
  readonly outDir: string;
  readonly searchDir: string;
  readonly pathSeparator: string;
}): Record<string, string> {
  // The trailing separator also searches the default TeX tree.
  const search = `${input.searchDir}${input.pathSeparator}`;
  return {
    openout_any: "p",
    openin_any: "p",
    TEXMFOUTPUT: input.outDir,
    max_print_line: "10000",
    TECTONIC_UNTRUSTED_MODE: "1",
    BIBINPUTS: search,
    BSTINPUTS: search,
  };
}

/** True when the `.aux` shows a bibliography, so bibtex and two more passes are needed. */
export const needsBibtex = (aux: string) =>
  aux.includes("\\citation") || aux.includes("\\bibdata") || aux.includes("\\bibstyle");

/** A rerun request, or a first pass that wrote a contents, figures or tables list it could not read yet. */
export const asksForRerun = (output: string) =>
  /Rerun to get|Label\(s\) may have changed|No file \S+\.(?:toc|lof|lot)\./.test(output);

const FILE_LINE = /^(?:(error|warning):\s+)?(\S+?\.\w+):(\d+):\s*(.+?)\s*$/;
const PREFIXED = /^(error|warning):\s*(.+?)\s*$/;
const BANG = /^!\s+(.+?)\s*$/;
const BANG_LINE = /\bl\.(\d+)/;
const WARNING = /^(?:LaTeX|Package \S+|Class \S+)\s+Warning:\s*(.+?)\s*$/;
const WARNING_LINE = /(?:on input line|line)\s+(\d+)/;
const BOX = /^((?:Over|Under)full \\[hv]box .+?) at lines? (\d+)/;
/** How far past a `! error` line its `l.<n>` reference is looked for. */
const BANG_CONTEXT_LINES = 12;

/**
 * Structured messages from a compiler log, in reading order: `file:line: message` (pdflatex with
 * `-file-line-error`, tectonic with an `error:`/`warning:` prefix), `! message` with its `l.<n>`
 * reference (never borrowed from the next `!`), LaTeX and package warnings, and over/underfull boxes.
 */
export function parseLatexLog(log: string): Array<LatexDiagnostic> {
  const lines = log.split(/\r?\n/);
  const out: Array<LatexDiagnostic> = [];
  const seen = new Set<string>();
  const push = (diagnostic: LatexDiagnostic) => {
    const key = `${diagnostic.level}\u0000${diagnostic.file}\u0000${diagnostic.line}\u0000${diagnostic.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(diagnostic);
  };
  for (const [index, line] of lines.entries()) {
    if (out.length >= MAX_DIAGNOSTICS) break;
    const fileLine = FILE_LINE.exec(line);
    if (fileLine !== null) {
      push({
        level: fileLine[1] === "warning" ? "warning" : "error",
        message: fileLine[4]!,
        line: Number(fileLine[3]),
        file: fileLine[2]!,
      });
      continue;
    }
    const bang = BANG.exec(line);
    if (bang !== null) {
      let lineNumber: number | null = null;
      for (const next of lines.slice(index + 1, index + 1 + BANG_CONTEXT_LINES)) {
        if (next.startsWith("!")) break;
        const reference = BANG_LINE.exec(next);
        if (reference !== null) {
          lineNumber = Number(reference[1]);
          break;
        }
      }
      push({ level: "error", message: bang[1]!, line: lineNumber, file: null });
      continue;
    }
    const prefixed = PREFIXED.exec(line);
    if (prefixed !== null) {
      push({
        level: prefixed[1] === "warning" ? "warning" : "error",
        message: prefixed[2]!,
        line: null,
        file: null,
      });
      continue;
    }
    const warning = WARNING.exec(line);
    if (warning !== null) {
      const reference = WARNING_LINE.exec(warning[1]!);
      push({
        level: "warning",
        message: warning[1]!,
        line: reference === null ? null : Number(reference[1]),
        file: null,
      });
      continue;
    }
    const box = BOX.exec(line);
    if (box !== null) {
      push({ level: "typesetting", message: box[1]!, line: Number(box[2]), file: null });
    }
  }
  return out;
}
