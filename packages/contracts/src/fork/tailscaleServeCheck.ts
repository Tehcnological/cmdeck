import * as Schema from "effect/Schema";

/** Fork-only (#91): whether other tailnet machines lose this server for want of a Serve route. */
export const TailscaleServeCheckStatus = Schema.Struct({
  /**
   * Linked environments or Tailscale HTTPS is on, the server listens only on loopback, Tailscale is
   * up, and no Serve route forwards to the server's port.
   */
  missing: Schema.Boolean,
  /** The port the server listens on, which the fix publishes. */
  port: Schema.Number,
  /** The Serve port of a route CMDeck added on request and still finds there, which Remove takes back. */
  addedServePort: Schema.optionalKey(Schema.Number),
});
export type TailscaleServeCheckStatus = typeof TailscaleServeCheckStatus.Type;

export class TailscaleServeCheckError extends Schema.TaggedError<TailscaleServeCheckError>()(
  "TailscaleServeCheckError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}
