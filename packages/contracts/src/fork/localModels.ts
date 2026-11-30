import * as Schema from "effect/Schema";

export const LocalModelsSetInput = Schema.Struct({ enabled: Schema.Boolean });
export type LocalModelsSetInput = typeof LocalModelsSetInput.Type;

export const LocalModelsSetResult = Schema.Struct({
  enabled: Schema.Boolean,
  /** Models unloaded from local engines to free the GPU, when turned off. */
  unloaded: Schema.Array(Schema.String),
});
export type LocalModelsSetResult = typeof LocalModelsSetResult.Type;
