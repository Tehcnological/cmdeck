/**
 * Vikunja accounts connected before the 0f7ae4e8ae upstream sync kept their server URL in a separate
 * `-base-url` secret. The URL is now the credential's `baseUrl` field, so each read folds the old
 * secret into the credential it returns. Reads never write: a write here would race connect and
 * disconnect (which hold the account lock) and could bring back a disconnected token.
 */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { IssueTrackerAccountId, IssueTrackerKind } from "@t3tools/contracts/issue";
import { VIKUNJA_KIND } from "@t3tools/issue-tracker-vikunja/shared/issueUrl";

import type * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import {
  decodeIssueTrackerCredential,
  encodeIssueTrackerCredential,
  issueTrackerSecretName,
} from "../../issue/IssueTrackerHostLive.ts";

const legacyBaseUrlSecretName = (
  tracker: IssueTrackerKind,
  accountId: IssueTrackerAccountId | null,
) => issueTrackerSecretName(tracker, accountId).replace(/-token$/u, "-base-url");

/** Reads a tracker account's stored credential, folding a pre-sync Vikunja server URL into it. */
export const readIssueTrackerSecret = Effect.fn("Vikunja.readIssueTrackerSecret")(function* (
  secrets: ServerSecretStore.ServerSecretStore["Service"],
  tracker: IssueTrackerKind,
  accountId: IssueTrackerAccountId | null,
) {
  const name = issueTrackerSecretName(tracker, accountId);
  const stored = yield* secrets.get(name);
  if (tracker !== VIKUNJA_KIND || Option.isNone(stored)) return stored;
  const legacyName = legacyBaseUrlSecretName(tracker, accountId);
  const legacy = yield* secrets.get(legacyName);
  if (Option.isNone(legacy)) return stored;
  const credential = decodeIssueTrackerCredential(stored.value);
  // A URL entered again after the sync wins over the old one.
  return Option.some(
    encodeIssueTrackerCredential({
      token: credential.token,
      fields: { baseUrl: new TextDecoder().decode(legacy.value), ...credential.fields },
    }),
  );
});
