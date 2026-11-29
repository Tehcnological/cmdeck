import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { CMDECK_WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { Button } from "../components/ui/button";
import { Switch } from "../components/ui/switch";
import { connectionAtomRuntime } from "../connection/runtime";
import { useAtomCommand } from "../state/use-atom-command";
import { channelList } from "./NotificationChannelsSection";
import {
  currentDeviceSupport,
  isThisDeviceSubscribed,
  removeServiceWorker,
  subscribeThisDevice,
  webPushStatus,
} from "./webPush";

const setWebPushEnabled = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:web-push-set-enabled",
  tag: CMDECK_WS_METHODS.webPushSetEnabled,
});

/** Settings > General: Web Push for the PWA (WI-3.11). */
export function WebPushSection() {
  const { environment } = useSettingsScope();
  return environment === null ? null : (
    <WebPush key={environment.environmentId} environmentId={environment.environmentId} />
  );
}

function WebPush({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const statusAtom = webPushStatus({ environmentId, input: {} });
  const status = AsyncResult.getOrElse(useAtomValue(statusAtom), () => null);
  const refreshStatus = useAtomRefresh(statusAtom);
  const refreshChannels = useAtomRefresh(channelList({ environmentId, input: {} }));
  const canChange = useAtomValue(setWebPushEnabled.permissionAtom(environmentId));
  const setEnabled = useAtomCommand(setWebPushEnabled);
  const support = currentDeviceSupport(environmentId);
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const publicKey = status?.publicKey ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the browser's push subscription lives outside React.
  useEffect(() => {
    if (support !== "supported" || publicKey === null) return;
    let live = true;
    void isThisDeviceSubscribed({ environmentId, publicKey }).then((value) => {
      if (live) setSubscribed(value);
    });
    return () => {
      live = false;
    };
  }, [support, environmentId, publicKey]);

  if (status === null) return null;

  const toggle = async (enabled: boolean) => {
    setBusy(true);
    setMessage(null);
    if (!enabled) await removeServiceWorker(environmentId).catch(() => undefined);
    await setEnabled({ environmentId, input: { enabled } });
    setBusy(false);
    if (!enabled) setSubscribed(false);
    refreshStatus();
    refreshChannels();
  };

  const subscribe = async () => {
    if (status.publicKey === null) return;
    setBusy(true);
    const outcome = await subscribeThisDevice({ environmentId, publicKey: status.publicKey });
    setBusy(false);
    setSubscribed(outcome === "subscribed");
    setMessage(
      outcome === "subscribed"
        ? gt("This device will get CMDeck notifications.")
        : outcome === "denied"
          ? gt("Notifications are blocked for this site. Allow them in the browser's settings.")
          : gt("Could not subscribe this device. Reload CMDeck and try again."),
    );
  };

  const unsubscribe = async () => {
    setBusy(true);
    await removeServiceWorker(environmentId).catch(() => undefined);
    setBusy(false);
    setSubscribed(false);
    setMessage(null);
  };

  const deviceNote =
    support === "desktop"
      ? gt("The desktop app shows its own notifications; subscribe your phone instead.")
      : support === "other-environment"
        ? gt("To subscribe this device, open this environment at its own address.")
        : support === "unsupported"
          ? gt(
              "This browser cannot get push notifications here. On iPhone or iPad, add CMDeck to the Home Screen and open it from there.",
            )
          : null;

  return (
    <SettingsSection id="web-push" title={gt("Web Push")}>
      <SettingsRow
        title={gt("Push notifications to phones and browsers")}
        description={gt(
          "Sends a short alert when a thread needs you or a run ends: its title, thread and kind, never message text. It travels encrypted through the device's push service (Apple, Google, Mozilla or Microsoft), which sees only when it is sent. Nothing is sent while you are using CMDeck in a focused window.",
        )}
        control={
          <Switch
            checked={status.enabled}
            disabled={!canChange || busy}
            aria-label={gt("Web Push")}
            onCheckedChange={(enabled) => void toggle(enabled)}
          />
        }
      />
      {status.enabled ? (
        <SettingsRow
          title={gt("This device")}
          description={
            deviceNote ??
            (subscribed === true
              ? gt(
                  "Subscribed. Signing this device out under Sharing & access stops its notifications.",
                )
              : gt("Not subscribed."))
          }
          control={
            support === "supported" && subscribed !== null ? (
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void (subscribed ? unsubscribe() : subscribe())}
              >
                {subscribed ? gt("Unsubscribe this device") : gt("Subscribe this device")}
              </Button>
            ) : null
          }
        >
          {message === null ? null : (
            <p className="pt-2 text-xs text-muted-foreground">{message}</p>
          )}
        </SettingsRow>
      ) : null}
    </SettingsSection>
  );
}

export const settingsSection = { page: "general", order: 13, Component: WebPushSection } as const;
