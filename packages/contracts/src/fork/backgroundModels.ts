import * as Schema from "effect/Schema";

import { NonNegativeInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { ProviderInstanceId } from "../providerInstance.ts";

/** One model, on one instance or text generator, that background writing reaches. */
export const BackgroundModelNoticeKey = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
});
export type BackgroundModelNoticeKey = typeof BackgroundModelNoticeKey.Type;

/** A local model that timed out on background writing this many times in a row. */
export const BackgroundModelNotice = Schema.Struct({
  ...BackgroundModelNoticeKey.fields,
  label: TrimmedNonEmptyString,
  timeouts: NonNegativeInt,
});
export type BackgroundModelNotice = typeof BackgroundModelNotice.Type;

export const BackgroundModelNotices = Schema.Struct({
  notices: Schema.Array(BackgroundModelNotice),
});
export type BackgroundModelNotices = typeof BackgroundModelNotices.Type;
