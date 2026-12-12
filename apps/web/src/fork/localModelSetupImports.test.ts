// oxlint-disable effecttsgo/node-builtin-import -- a plain test that follows source imports.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { expect, it } from "vite-plus/test";

const sourceDirectory = NodePath.dirname(import.meta.dirname);

function resolveImport(from: string, specifier: string): string | undefined {
  const base = NodePath.resolve(NodePath.dirname(from), specifier);
  return [base, `${base}.ts`, `${base}.tsx`, NodePath.join(base, "index.ts")].find(
    (candidate) => NodeFS.existsSync(candidate) && NodeFS.statSync(candidate).isFile(),
  );
}

/** Every web source file a module loads through relative static imports. */
function staticImportClosure(entry: string): ReadonlySet<string> {
  const seen = new Set<string>();
  const pending = [entry];
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const text = NodeFS.readFileSync(file, "utf8");
    for (const match of text.matchAll(
      /^(?:import|export)\s(?!type\s)[^;]*?from\s+"(\.[^"]+)"/gms,
    )) {
      const resolved = resolveImport(file, match[1]!);
      if (resolved !== undefined) pending.push(resolved);
    }
  }
  return seen;
}

// regression: cmdeck#254 Settings > Inference loaded the whole welcome page for its install terminal
it("keeps the welcome page out of the local model dialog's imports", () => {
  const closure = staticImportClosure(
    NodePath.join(sourceDirectory, "components/settings/UseLocalModelDialog.tsx"),
  );
  expect(closure.size).toBeGreaterThan(10);
  expect(closure).not.toContain(
    NodePath.join(sourceDirectory, "components/onboarding/WelcomePage.tsx"),
  );
});
