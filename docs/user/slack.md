# Slack

Connect a Slack app to follow and steer a thread from Slack: messages you send the app in a direct
message become turns on a thread you choose, the thread's notifications come back to you, and
approval requests arrive with **Approve** and **Deny** buttons.

CMDeck uses Slack's Socket Mode: it opens a connection to Slack, so it needs no open port or public
address. While the app is on, CMDeck keeps a connection to `slack.com` open, and your messages pass
through Slack's servers. While it is off, CMDeck makes no request to Slack.

It works like the [Telegram bot](./telegram.md); the differences are below.

## Create the Slack app

1. At [api.slack.com/apps](https://api.slack.com/apps), choose **Create New App → From a manifest**,
   pick your workspace and paste:

   ```yaml
   display_information:
     name: CMDeck
   features:
     app_home:
       messages_tab_enabled: true
       messages_tab_read_only_enabled: false
     bot_user:
       display_name: CMDeck
   oauth_config:
     scopes:
       bot:
         - chat:write
         - im:history
   settings:
     event_subscriptions:
       bot_events:
         - message.im
     interactivity:
       is_enabled: true
     socket_mode_enabled: true
   ```

   This turns on Socket Mode, direct messages to the app, its buttons, and the two scopes it needs:
   `chat:write` to post and update messages, `im:history` to receive your direct messages.

2. Under **Basic Information → App-Level Tokens**, generate a token with the `connections:write`
   scope. It starts with `xapp-`.
3. Under **Install App**, install the app to your workspace and copy the **Bot User OAuth Token**.
   It starts with `xoxb-`.
4. Find your Slack member id: open your profile, choose **⋮** and **Copy member ID** (it looks like
   `U0123ABCD`).

## Connect it

In CMDeck, open **Settings → General → Slack**, paste both tokens, enter your member id (several
ids can be separated by commas) and choose **Connect**.

Both tokens are kept together in CMDeck's encrypted secret store; settings hold only a reference to
them. An app with no allowed member id is refused. Anyone else who messages the app gets no answer,
and each such message is recorded in the [audit log](./audit-log.md).

The app then appears under **Settings → General → Notification channels**, where you can turn it
off (the connection closes at once), turn it back on, or delete it (which also deletes the stored
tokens).

### Enterprise Grid

A workspace that belongs to an Enterprise Grid organization is refused unless you list the
organization's id (it looks like `E0123ABCD`) in the **Enterprise Grid organization ids** field when
connecting. CMDeck checks this when it connects and on every message. A refused workspace is
recorded in the audit log, and CMDeck stops connecting until you turn the channel off and on again.

## Choose the thread

Open a direct message with the app and send `bind` (Slack keeps messages that start with `/` for its
own commands, so the words have no slash), then pick a thread. From then on:

- text you send becomes a new turn on that thread, as if typed in the composer;
- when a run ends, you get its outcome and that run's last reply, if it gave one;
- approval requests from that thread arrive with **Approve** and **Deny**.

`unbind` stops forwarding and `help` lists the commands. **Unbind** under
**Settings → General → Slack** does the same as `unbind`.

A Slack thread inside the direct message is its own chat: send `bind` there to tie that Slack thread
to a different CMDeck thread. A Slack thread hears only about the CMDeck thread it is bound to,
while the main direct message hears about every thread.

Only direct messages with the app are served. Buttons work only in a direct message, never in a
channel.

## Approvals

Approvals work as in [Telegram](./telegram.md#approvals): each button answers exactly the request
it was sent for, once, and no answer within five minutes denies the request. When a button cannot
act, Slack shows you a note only you can see.
