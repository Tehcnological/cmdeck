/**
 * An address for a link card whose agent named the machine only in the user's words. The
 * card prefills it for the user to check, edit and confirm; nothing links without that.
 */
import { DEFAULT_SERVER_PORT } from "@t3tools/shared/appIdentity";
import { readTailscalePeers, type TailscalePeer } from "@t3tools/tailscale";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

export class LinkSuggestions extends Context.Service<
  LinkSuggestions,
  {
    /** The address of the one tailnet machine the hint names, else nothing. Never fails. */
    readonly forHint: (hint: string) => Effect.Effect<string | undefined>;
  }
>()("t3/fork/linkSuggestions/LinkSuggestions") {}

const wanted = (hint: string) =>
  hint
    .trim()
    .toLowerCase()
    .replace(/^(?:my|our|the)\s+/u, "");

/**
 * The peer whose tailnet name or host name is the hint, ignoring case, at the default
 * server port. Two peers by that name suggest neither: the card must not pick for the user.
 */
export const tailnetPeerUrl = (
  peers: ReadonlyArray<TailscalePeer>,
  hint: string,
): string | undefined => {
  const name = wanted(hint);
  if (name.length === 0) return undefined;
  const addresses = new Set(
    peers
      .filter((peer) => peer.name.toLowerCase() === name || peer.hostName.toLowerCase() === name)
      .map((peer) => peer.ipv4),
  );
  const [address, ...others] = addresses;
  return address === undefined || others.length > 0
    ? undefined
    : `http://${address}:${DEFAULT_SERVER_PORT}`;
};

const fromPeers = (peers: Effect.Effect<ReadonlyArray<TailscalePeer>>) =>
  LinkSuggestions.of({
    forHint: Effect.fn("LinkSuggestions.forHint")(function* (hint: string) {
      return tailnetPeerUrl(yield* peers, hint);
    }),
  });

/** Reads the tailnet from the local `tailscale` CLI; without one, or on any error, no suggestion. */
export const layer = Layer.effect(
  LinkSuggestions,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return fromPeers(
      readTailscalePeers.pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.orElseSucceed((): ReadonlyArray<TailscalePeer> => []),
      ),
    );
  }),
);

/** A fixed tailnet, for tests. `reads` counts the lookups. */
export const layerOf = (peers: ReadonlyArray<TailscalePeer>, reads?: { count: number }) =>
  Layer.succeed(
    LinkSuggestions,
    fromPeers(
      Effect.sync(() => {
        if (reads !== undefined) reads.count += 1;
        return peers;
      }),
    ),
  );
