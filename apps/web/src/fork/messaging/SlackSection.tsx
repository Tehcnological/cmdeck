import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, MessagingErrorReason } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { useSettingsScope } from "../../components/settings/SettingsScopeContext";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { useAtomCommand } from "../../state/use-atom-command";
import { channelList } from "../NotificationChannelsSection";
import { messagingErrorReason, splitAllowlist } from "./messaging.logic";
import { ChatRows, chatList, connectBot } from "./TelegramSection";

/**
 * Settings > General: connect a Slack app over Socket Mode (WI-3.02). Enabling, disabling and
 * deleting it happen in Notification channels, like any channel.
 */
export function SlackSection() {
  const { environment } = useSettingsScope();
  return environment === null ? null : (
    <Slack key={environment.environmentId} environmentId={environment.environmentId} />
  );
}

function Slack({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const refreshChats = useAtomRefresh(chatList({ environmentId, input: {} }));
  const refreshChannels = useAtomRefresh(channelList({ environmentId, input: {} }));
  const canChange = useAtomValue(connectBot.permissionAtom(environmentId));
  const connect = useAtomCommand(connectBot, { reportFailure: false });
  const [botToken, setBotToken] = useState("");
  const [appToken, setAppToken] = useState("");
  const [allowed, setAllowed] = useState("");
  const [enterprises, setEnterprises] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const problems: Partial<Record<MessagingErrorReason, string>> = {
    empty_allowlist: gt(
      "Add at least one Slack member id. Without one the bot would answer no one.",
    ),
    invalid_sender_id: gt("Slack member ids look like U0123ABCD."),
    invalid_enterprise_id: gt("Enterprise Grid organization ids look like E0123ABCD."),
    invalid_token: gt(
      "Paste the bot token (xoxb-) and the app-level token (xapp-) from your Slack app.",
    ),
    unavailable: gt("Messaging is not available on this server."),
  };

  const submit = async () => {
    setBusy(true);
    const result = await connect({
      environmentId,
      input: {
        kind: "slack",
        name: "Slack",
        token: botToken.trim(),
        appToken: appToken.trim(),
        allowedUserIds: splitAllowlist(allowed),
        allowedEnterpriseIds: splitAllowlist(enterprises),
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      const reason = messagingErrorReason(Cause.squash(result.cause));
      setMessage((reason === null ? null : problems[reason]) ?? gt("Could not connect the app."));
      return;
    }
    setBotToken("");
    setAppToken("");
    setAllowed("");
    setEnterprises("");
    setMessage(gt("Connected. Send the bot bind in a direct message to choose its thread."));
    refreshChannels();
    refreshChats();
  };

  return (
    <SettingsSection id="slack" title={gt("Slack")}>
      <SettingsRow
        title={gt("Connect an app")}
        description={gt(
          "Create a Slack app with Socket Mode on, install it to your workspace and paste its bot token and app-level token. Only the Slack member ids you list can use it, and only in a direct message. While it is on, CMDeck keeps a connection open to slack.com; messages pass through Slack.",
        )}
      >
        <div className="grid gap-2 pt-2">
          <Input
            type="password"
            autoComplete="off"
            value={botToken}
            disabled={!canChange}
            placeholder={gt("Bot token (xoxb-)")}
            aria-label={gt("Bot token (xoxb-)")}
            onChange={(event) => setBotToken(event.target.value)}
          />
          <Input
            type="password"
            autoComplete="off"
            value={appToken}
            disabled={!canChange}
            placeholder={gt("App-level token (xapp-)")}
            aria-label={gt("App-level token (xapp-)")}
            onChange={(event) => setAppToken(event.target.value)}
          />
          <Input
            value={allowed}
            disabled={!canChange}
            placeholder={gt("Your Slack member id, such as U0123ABCD")}
            aria-label={gt("Allowed Slack member ids")}
            onChange={(event) => setAllowed(event.target.value)}
          />
          <Input
            value={enterprises}
            disabled={!canChange}
            placeholder={gt("Enterprise Grid organization ids (only for Grid workspaces)")}
            aria-label={gt("Allowed Enterprise Grid organization ids")}
            onChange={(event) => setEnterprises(event.target.value)}
          />
          {message === null ? null : <p className="text-xs text-muted-foreground">{message}</p>}
          <div>
            <Button
              size="sm"
              disabled={
                !canChange ||
                busy ||
                botToken.trim() === "" ||
                appToken.trim() === "" ||
                allowed.trim() === ""
              }
              onClick={() => void submit()}
            >
              <T>Connect</T>
            </Button>
          </div>
        </div>
      </SettingsRow>
      <ChatRows
        environmentId={environmentId}
        kind="slack"
        unbound={gt("Not bound. Send bind to the bot to choose a thread.")}
      />
    </SettingsSection>
  );
}

export const settingsSection = { page: "general", order: 12, Component: SlackSection } as const;
