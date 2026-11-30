import { expect, it } from "vite-plus/test";

import skill from "../../../../skills/design-critique/SKILL.md?raw";

// The design-critique skill's contrast expression, run as preview_evaluate runs it: in a real page.
const expression = /```js\n([\s\S]*?)```/.exec(skill)![1]!;
type Row = { readonly text: string; readonly ratio: number };
const evaluate = () => new Function(`return ${expression}`)() as ReadonlyArray<Row>;

it("measures contrast of oklch() and color() text as sRGB", () => {
  const page = document.body.appendChild(document.createElement("div"));
  using _page = { [Symbol.dispose]: () => page.remove() };
  page.innerHTML = `
    <div style="background: oklch(1 0 0)">
      <p style="color: oklch(0 0 0)">Black on white</p>
      <p style="color: color(srgb 0 0 0)">Black as color()</p>
      <p style="color: oklch(0.8 0 0)">Muted grey</p>
    </div>
    <div style="background: oklch(0.2 0 0 / 0)"><span style="color: oklch(0.95 0 0)">Pale on page</span></div>
  `;
  const rows = evaluate();
  const ratio = (text: string) => rows.find((row) => row.text === text)?.ratio;
  expect(ratio("Black on white")).toBeUndefined();
  expect(ratio("Black as color()")).toBeUndefined();
  expect(ratio("Muted grey")).toBeGreaterThan(1.5);
  expect(ratio("Muted grey")).toBeLessThan(2.2);
  // A transparent oklch() background is skipped, so the pale text is measured on the white page.
  expect(ratio("Pale on page")).toBeLessThan(1.3);
});
