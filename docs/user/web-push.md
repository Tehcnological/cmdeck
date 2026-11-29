# Web Push notifications

Get a notification on your phone, or in a browser, when a thread needs your
approval or input, a run ends, or a workflow needs you. Tapping it opens the
thread. It works with the web app installed on a phone, including
[through Cloudflare Access](./pwa-cloudflare-access.md), and needs no T3
Connect and no messaging app.

## Turn it on

1. On the host, open **Settings → General → Web Push** and turn on **Push
   notifications to phones and browsers**. The first time, CMDeck makes its own
   push keys and keeps them in the host's secret store.
2. On each device that should get notifications, open CMDeck at the host's own
   address (your tunnel address, for example), go to the same section and
   choose **Subscribe this device**, then allow notifications when the browser
   asks.

- **iPhone or iPad (iOS 16.4 or later):** subscribe from the app on the Home
  Screen, not from a Safari tab. Add it with Share → **Add to Home Screen**
  first.
- **Android, desktop Chrome, Edge, Firefox and Safari:** subscribe from the
  browser tab or the installed app.
- **The CMDeck desktop app** shows its own notifications and does not subscribe.

## When a notification is sent

- A thread waiting for approval or input notifies once it has waited 5 seconds.
  If you answer sooner, nothing is sent.
- One thread notifies at most once a minute, so a thread that keeps changing
  state does not buzz your phone again and again.
- Nothing is sent while you are using CMDeck: a CMDeck window or tab, on any
  device, that is visible, focused and saw a key press, tap or mouse move in the
  last minute or so. A window left open on an unattended machine does not
  silence your phone.
- At most 30 notifications an hour, like other notification channels.

## What the push service sees

Your browser chose a push service when it subscribed: Apple's for Safari and
iPhone, Google's for Chrome and Android, Mozilla's for Firefox, Microsoft's for
Edge. CMDeck sends each notification to that service, which forwards it to your
device. CMDeck sends to no other address.

- Each notification is encrypted for your device (RFC 8291). The push service
  sees when a notification is sent and to which subscription, never what it
  says.
- What your device decrypts is the notification title (such as "Needs input",
  "Run completed" or "CMDeck alert"), the thread's id and the kind of event. It never carries
  message text, the thread's title, commands or file names.
- CMDeck identifies itself to the push service with its own public key and the
  CMDeck project address, never your name or email.

## Stop notifications

- **One device:** choose **Unsubscribe this device** on that device.
- **A lost or old device:** sign it out under **Settings → Sharing & access**.
  Each subscription belongs to the sign-in that made it, so it stops at once.
  A sign-in that expires stops its notifications too.
- **Everything:** turn **Web Push** off. CMDeck forgets every subscribed device
  and sends nothing more. Each device removes CMDeck's service worker the next
  time it opens CMDeck; the device you turned it off from removes it at once.
  Turning it back on keeps the same keys. A device that was not opened while
  Web Push was off signs itself up again the next time it opens CMDeck; the
  others choose **Subscribe this device** again.

Deleting the **Web Push** row under **Notification channels** also deletes its
keys.

## Troubleshooting

- **No Subscribe button on iPhone:** open CMDeck from the Home Screen, not
  Safari.
- **"Notifications are blocked for this site":** allow notifications for the
  site in the browser or system settings, then subscribe again.
- **Subscribing fails behind Cloudflare Access:** your Access sign-in may have
  expired. Reload CMDeck, sign in to Access, and try again.
- **A notification never arrives:** check Focus or Do Not Disturb on the phone,
  and whether the **Web Push** channel is still on under **Notification
  channels**.
