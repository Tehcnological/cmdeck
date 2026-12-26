import type { LatexCompileResult } from "@t3tools/contracts/fork";
import { describe, expect, it } from "vite-plus/test";

import { compileBlocked, diagnosticText, failureLines, showsCompileAction } from "./latex.logic";

describe("showsCompileAction", () => {
  it.each([
    [{ relativePath: "paper/main.tex", compiler: "tectonic", canWrite: true }, true],
    [{ relativePath: "MAIN.TEX", compiler: "pdflatex", canWrite: true }, true],
    // No compiler on the server hides it, as does a status not loaded yet.
    [{ relativePath: "main.tex", compiler: null, canWrite: true }, false],
    [{ relativePath: "main.tex", compiler: undefined, canWrite: true }, false],
    [{ relativePath: "main.tex", compiler: "tectonic", canWrite: false }, false],
    [{ relativePath: "main.pdf", compiler: "tectonic", canWrite: true }, false],
    [{ relativePath: null, compiler: "tectonic", canWrite: true }, false],
  ] as const)("%o shows: %s", (input, expected) => {
    expect(showsCompileAction(input)).toBe(expected);
  });
});

describe("compileBlocked", () => {
  it.each([
    [{ running: false, savePending: false }, false],
    // An edit still in the save debounce would be missing from the PDF.
    [{ running: false, savePending: true }, true],
    [{ running: true, savePending: false }, true],
  ] as const)("%o blocks: %s", (input, expected) => {
    expect(compileBlocked(input)).toBe(expected);
  });
});

describe("failureLines", () => {
  const result = (overrides: Partial<LatexCompileResult>): LatexCompileResult => ({
    ok: false,
    compiler: "pdflatex",
    pdfPath: null,
    diagnostics: [],
    log: "",
    timedOut: false,
    ...overrides,
  });

  it("lists errors as file:line: message before warnings, without box hints", () => {
    expect(
      failureLines(
        result({
          diagnostics: [
            { level: "typesetting", message: "Overfull \\hbox", line: 3, file: null },
            { level: "warning", message: "Citation undefined", line: 9, file: null },
            {
              level: "error",
              message: "Undefined control sequence.",
              line: 5,
              file: "./main.tex",
            },
            { level: "error", message: "Emergency stop.", line: null, file: null },
          ],
        }),
      ),
    ).toEqual([
      "./main.tex:5: Undefined control sequence.",
      "Emergency stop.",
      "9: Citation undefined",
    ]);
  });

  it("falls back to the log's last lines when nothing parsed", () => {
    expect(failureLines(result({ log: "a\n\nb\nc\n" }), 2)).toEqual(["b", "c"]);
  });

  it("formats a diagnostic with only a file", () => {
    expect(diagnosticText({ level: "error", message: "x", line: null, file: "a.tex" })).toBe(
      "a.tex: x",
    );
  });
});
