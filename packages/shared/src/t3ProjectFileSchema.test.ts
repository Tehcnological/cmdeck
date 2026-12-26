import { T3_PROJECT_FILE_SCHEMA_URL } from "@t3tools/contracts/t3ProjectFile";
import { describe, expect, it } from "vite-plus/test";

import committed from "../../../schemas/t3.json" with { type: "json" };
import { buildT3ProjectFileJsonSchema } from "./t3ProjectFile.ts";

// The fork has no site to serve the schema from, so `$schema` points at this committed copy.
describe("schemas/t3.json", () => {
  it("matches the project file schema, so editors validate against the current shape", () => {
    expect(committed).toEqual(buildT3ProjectFileJsonSchema());
  });

  it("is served from this repository", () => {
    expect(T3_PROJECT_FILE_SCHEMA_URL).toBe(
      "https://raw.githubusercontent.com/Tehcnological/cmdeck/main/schemas/t3.json",
    );
  });
});
