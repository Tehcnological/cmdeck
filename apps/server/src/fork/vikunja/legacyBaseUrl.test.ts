import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { IssueTrackerAccountId } from "@t3tools/contracts";
import { VIKUNJA_KIND } from "@t3tools/issue-tracker-vikunja/shared/issueUrl";
import type { StandaloneIssueTrackerApi } from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as IssueTrackerConnections from "../../issue/IssueTrackerConnections.ts";
import * as IssueTrackerHostLive from "../../issue/IssueTrackerHostLive.ts";
import * as IssueTrackerRegistry from "../../issue/IssueTrackerRegistry.ts";
import * as IssueTrackerBindings from "../../persistence/IssueTrackerBindings.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";

const ADDED = IssueTrackerAccountId.make("added-account");

const fakeSecrets = (secrets: Map<string, string>) =>
  Layer.mock(ServerSecretStore.ServerSecretStore)({
    get: (name) =>
      Effect.succeed(
        Option.map(Option.fromNullishOr(secrets.get(name)), (value) =>
          new TextEncoder().encode(value),
        ),
      ),
    set: (name, value) =>
      Effect.sync(() => void secrets.set(name, new TextDecoder().decode(value))),
    remove: (name) => Effect.sync(() => void secrets.delete(name)),
  });

// Pre-sync layout: the bare token, and the server URL in its own secret.
const legacySecrets = () =>
  new Map([
    ["issue-tracker-dmlrdW5qYQ-token", "fake-token-1"],
    ["issue-tracker-dmlrdW5qYQ-base-url", "https://work.vikunja.example"],
  ]);

describe("pre-sync Vikunja server URL", () => {
  it.effect("is folded into the credential the tracker reads, and the old secret removed", () => {
    const secrets = legacySecrets();
    return Effect.gen(function* () {
      const host = yield* IssueTrackerHost.IssueTrackerHost;
      const credential = yield* host.credentials.get(VIKUNJA_KIND);
      expect(Option.getOrThrow(credential)).toEqual({
        token: "fake-token-1",
        fields: { baseUrl: "https://work.vikunja.example" },
      });
      expect(Object.fromEntries(secrets)).toEqual({
        "issue-tracker-dmlrdW5qYQ-token": JSON.stringify({
          token: "fake-token-1",
          fields: { baseUrl: "https://work.vikunja.example" },
        }),
      });
      // Read again from the new layout alone.
      expect(yield* host.credentials.get(VIKUNJA_KIND)).toEqual(credential);
    }).pipe(Effect.provide(IssueTrackerHostLive.layer.pipe(Layer.provide(fakeSecrets(secrets)))));
  });

  it.effect("shows an added account in Settings with its server URL", () => {
    const secrets = new Map([
      [`issue-tracker-dmlrdW5qYQ-account-${ADDED}-token`, "fake-token-2"],
      [`issue-tracker-dmlrdW5qYQ-account-${ADDED}-base-url`, "https://home.vikunja.example:8443"],
    ]);
    const tracker = {
      kind: VIKUNJA_KIND,
      standalone: {
        tracker: VIKUNJA_KIND,
        host: "vikunja",
        credential: { label: "API token", helpUrl: null },
      },
      probeCredential: ({ fields }: { readonly fields: Record<string, string> }) =>
        Effect.succeed({ account: "fake-user", baseUrl: fields["baseUrl"], scopes: [] }),
    } as unknown as StandaloneIssueTrackerApi;
    const layer = IssueTrackerConnections.layer.pipe(
      Layer.provideMerge(IssueTrackerBindings.layer),
      Layer.provideMerge(
        Layer.mergeAll(
          SqlitePersistence.layerMemory,
          Layer.succeed(
            IssueTrackerRegistry.IssueTrackerRegistry,
            IssueTrackerRegistry.fromTrackers([tracker]),
          ),
          fakeSecrets(secrets),
          Layer.succeed(
            SecureRandom.SecureRandom,
            SecureRandom.make((size) => new Uint8Array(size)),
          ),
        ),
      ),
    );
    return Effect.gen(function* () {
      const bindings = yield* IssueTrackerBindings.IssueTrackerBindingsRepository;
      yield* bindings.addAccount({
        tracker: VIKUNJA_KIND,
        accountId: ADDED,
        createdAt: "2026-11-01T00:00:00.000Z",
      });
      const connections = yield* IssueTrackerConnections.IssueTrackerConnections;
      expect((yield* connections.list).accounts).toMatchObject([
        {
          accountId: ADDED,
          account: "fake-user",
          baseUrl: "https://home.vikunja.example:8443",
          fields: { baseUrl: "https://home.vikunja.example:8443" },
        },
      ]);
      expect([...secrets.keys()]).toEqual([`issue-tracker-dmlrdW5qYQ-account-${ADDED}-token`]);
    }).pipe(Effect.provide(layer));
  });
});
