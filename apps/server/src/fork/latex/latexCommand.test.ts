import { describe, expect, it } from "@effect/vitest";

import {
  asksForRerun,
  compilerArgs,
  compilerEnv,
  needsBibtex,
  parseLatexLog,
} from "./latexCommand.ts";

describe("compilerArgs", () => {
  it.each([
    [
      "tectonic",
      ["--untrusted", "--only-cached", "--keep-logs", "--outdir", "/tmp/out", "--", "main.tex"],
    ],
    [
      "pdflatex",
      [
        "-interaction=nonstopmode",
        "-no-shell-escape",
        "-file-line-error",
        "-output-directory",
        "/tmp/out",
        "--",
        "main.tex",
      ],
    ],
  ] as const)("%s", (compiler, args) => {
    expect(compilerArgs(compiler, "main.tex", "/tmp/out")).toEqual(args);
  });

  it.each([
    ["tectonic", "--untrusted"],
    ["pdflatex", "-no-shell-escape"],
  ] as const)("%s keeps shell escape off with %s", (compiler, guard) => {
    const args = compilerArgs(compiler, "-shell-escape.tex", "/tmp/out");
    expect(args).toContain(guard);
    expect(args).not.toContain("-shell-escape");
    expect(args).not.toContain("-Z");
    // A document named like a flag follows `--`, so it is never read as one.
    expect(args.slice(-2)).toEqual(["--", "-shell-escape.tex"]);
  });
});

describe("compilerEnv", () => {
  it("confines TeX's reads and writes and searches the document's folder", () => {
    expect(compilerEnv({ outDir: "/tmp/out", searchDir: "/p/doc", pathSeparator: ":" })).toEqual({
      openout_any: "p",
      openin_any: "p",
      TEXMFOUTPUT: "/tmp/out",
      max_print_line: "10000",
      TECTONIC_UNTRUSTED_MODE: "1",
      BIBINPUTS: "/p/doc:",
      BSTINPUTS: "/p/doc:",
    });
  });

  it("joins Windows search paths with a semicolon, since drive paths hold colons", () => {
    expect(
      compilerEnv({ outDir: "C:\\t", searchDir: "C:\\p\\doc", pathSeparator: ";" }).BIBINPUTS,
    ).toBe("C:\\p\\doc;");
  });
});

describe("needsBibtex and asksForRerun", () => {
  it.each([
    ["\\relax\n\\citation{knuth}", true],
    ["\\relax\n\\bibdata{refs}", true],
    ["\\relax\n\\@writefile{toc}{}", false],
  ])("%j needs bibtex: %s", (aux, expected) => {
    expect(needsBibtex(aux)).toBe(expected);
  });

  it("spots the rerun request", () => {
    expect(
      asksForRerun(
        "LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.",
      ),
    ).toBe(true);
    expect(asksForRerun("Output written on main.pdf (1 page).")).toBe(false);
  });

  it.each(["No file main.toc.", "No file chapter-1.lof.", "No file main.lot."])(
    "reruns when the first pass had no %s",
    (output) => {
      expect(asksForRerun(`${output}\nOutput written on main.pdf (2 pages).`)).toBe(true);
    },
  );

  it("does not rerun for a missing input file", () => {
    expect(asksForRerun("No file main.bbl.")).toBe(false);
  });
});

describe("parseLatexLog", () => {
  it.each([
    [
      "pdflatex -file-line-error",
      "(./main.tex\n./main.tex:5: Undefined control sequence.\nl.5 \\foo\n\n./main.tex:9: LaTeX Error: Environment itemz undefined.\n",
      [
        { level: "error", message: "Undefined control sequence.", line: 5, file: "./main.tex" },
        {
          level: "error",
          message: "LaTeX Error: Environment itemz undefined.",
          line: 9,
          file: "./main.tex",
        },
      ],
    ],
    [
      "pdflatex on a Windows drive path",
      "C:/Users/me/paper/main.tex:12: Missing $ inserted.\n",
      [
        {
          level: "error",
          message: "Missing $ inserted.",
          line: 12,
          file: "C:/Users/me/paper/main.tex",
        },
      ],
    ],
    [
      "bang errors never borrow the next one's line",
      "! Font OT1/cmr/m/n/10=foo not loadable.\n! Missing number, treated as zero.\n<to be read again>\nl.3 \\hskip x\n",
      [
        {
          level: "error",
          message: "Font OT1/cmr/m/n/10=foo not loadable.",
          line: null,
          file: null,
        },
        { level: "error", message: "Missing number, treated as zero.", line: 3, file: null },
      ],
    ],
    [
      "tectonic",
      'note: "version 2" Tectonic command-line interface activated\nerror: main.tex:5: Undefined control sequence\nerror: halted on potentially-recoverable error as specified\nwarning: main.tex:20: Overfull \\hbox (15.0pt too wide) in paragraph at lines 20--21\n',
      [
        { level: "error", message: "Undefined control sequence", line: 5, file: "main.tex" },
        {
          level: "error",
          message: "halted on potentially-recoverable error as specified",
          line: null,
          file: null,
        },
        {
          level: "warning",
          message: "Overfull \\hbox (15.0pt too wide) in paragraph at lines 20--21",
          line: 20,
          file: "main.tex",
        },
      ],
    ],
    [
      "warnings and boxes",
      "LaTeX Warning: Reference `fig:x' on page 1 undefined on input line 12.\nPackage natbib Warning: Citation `knuth' on page 1 undefined on input line 14.\nOverfull \\hbox (15.0pt too wide) in paragraph at lines 20--21\n",
      [
        {
          level: "warning",
          message: "Reference `fig:x' on page 1 undefined on input line 12.",
          line: 12,
          file: null,
        },
        {
          level: "warning",
          message: "Citation `knuth' on page 1 undefined on input line 14.",
          line: 14,
          file: null,
        },
        {
          level: "typesetting",
          message: "Overfull \\hbox (15.0pt too wide) in paragraph",
          line: 20,
          file: null,
        },
      ],
    ],
    ["a clean run", "Output written on main.pdf (1 page, 12345 bytes).\n", []],
  ] as const)("%s", (_name, log, expected) => {
    expect(parseLatexLog(log)).toEqual(expected);
  });

  it("drops repeats and stops at the cap", () => {
    expect(parseLatexLog("./a.tex:1: x\n./a.tex:1: x\n")).toHaveLength(1);
    const flood = Array.from({ length: 500 }, (_, index) => `./a.tex:${index + 1}: x`).join("\n");
    expect(parseLatexLog(flood)).toHaveLength(200);
  });
});
