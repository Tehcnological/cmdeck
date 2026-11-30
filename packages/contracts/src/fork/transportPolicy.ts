import * as Schema from "effect/Schema";
import * as HttpServerRespondable from "effect/http/HttpServerRespondable";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export const REMOTE_TRANSPORT_NOT_ALLOWED_CODE = "REMOTE_TRANSPORT_NOT_ALLOWED";

export const REMOTE_TRANSPORT_NOT_ALLOWED_MESSAGE =
  "This host only accepts remote connections over private end-to-end-encrypted transports (Tailscale or SSH). Connect over one of those, or change the policy on the host.";

/** The host's `private-e2ee-only` policy refused the transport this request arrived over. */
export class EnvironmentRemoteTransportNotAllowedError extends Schema.TaggedError<EnvironmentRemoteTransportNotAllowedError>()(
  "EnvironmentRemoteTransportNotAllowedError",
  {
    code: Schema.Literal(REMOTE_TRANSPORT_NOT_ALLOWED_CODE),
    message: Schema.String,
  },
  { httpApiStatus: 403 },
) {
  [HttpServerRespondable.symbol]() {
    return HttpServerResponse.schemaJson(EnvironmentRemoteTransportNotAllowedError)(this, {
      status: 403,
    });
  }
}
