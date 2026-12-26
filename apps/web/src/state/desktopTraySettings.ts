import { markedTextEnglish, type MarkedText } from "@t3tools/client-runtime/errors";
import type { DesktopBridge, DesktopTraySettings } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { msg } from "gt-react";

type DesktopTrayBridge = Required<Pick<DesktopBridge, "getTraySettings" | "setTraySettings">>;

class DesktopTraySettingsUnavailableError extends Schema.TaggedError<DesktopTraySettingsUnavailableError>()(
  "DesktopTraySettingsUnavailableError",
  {},
) {
  get i18nMessage(): MarkedText {
    return [msg("Tray settings are unavailable.")];
  }
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }
}

class DesktopTraySettingsLoadError extends Schema.TaggedError<DesktopTraySettingsLoadError>()(
  "DesktopTraySettingsLoadError",
  { cause: Schema.Defect() },
) {
  get i18nMessage(): MarkedText {
    return [msg("Failed to load tray settings.")];
  }
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }
}

/** Absent outside the desktop app and in desktop builds without a tray. */
export function getDesktopTrayBridge(): DesktopTrayBridge | undefined {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const getTraySettings = bridge?.getTraySettings;
  const setTraySettings = bridge?.setTraySettings;
  return getTraySettings && setTraySettings ? { getTraySettings, setTraySettings } : undefined;
}

const loadDesktopTraySettings = Effect.fn("loadDesktopTraySettings")(function* () {
  const bridge = getDesktopTrayBridge();
  if (!bridge) {
    return yield* new DesktopTraySettingsUnavailableError();
  }
  return yield* Effect.tryPromise({
    try: (): Promise<DesktopTraySettings> => bridge.getTraySettings(),
    catch: (cause) => new DesktopTraySettingsLoadError({ cause }),
  });
});

export const desktopTraySettingsAtom = Atom.make(loadDesktopTraySettings()).pipe(
  Atom.keepAlive,
  Atom.withLabel("desktop:tray-settings:load"),
);

export function refreshDesktopTraySettings(): void {
  appAtomRegistry.refresh(desktopTraySettingsAtom);
}
