# CMDeck on your phone through Cloudflare Access

Install CMDeck's web app on a phone and reach your machine through the
[Cloudflare Tunnel](./cloudflare-tunnel.md) you run, with Cloudflare Access in
front. Set up the tunnel and Access first, and pair the phone's browser as that
page describes.

## Install the app

Open your tunnel address, such as `https://t3.example.com`, in the phone's
browser, sign in to Access, and pair. Then:

- **iPhone or iPad (Safari):** Share → **Add to Home Screen**.
- **Android (Chrome):** menu → **Install app** or **Add to Home screen**.

The installed app opens full screen and keeps its own pairing. It has no
offline mode. For notifications, see [Web Push notifications](./web-push.md).

## When the Access sign-in expires

Access signs you in for a while (24 hours unless you changed **Session
Duration** on the application). An open app keeps working while its connection
stays up. When the connection drops after the sign-in has expired, for example
after the phone was locked, CMDeck notices that Access answered instead of your
machine and stops reconnecting. A notice says **Sign in to Cloudflare Access
again**:

1. Choose **Sign in**. The app reloads, and Access shows its login page.
2. Sign in. Access sends you back, and CMDeck reconnects on its own.

CMDeck asks only for addresses that can sit behind Access: an `https` address
on a public domain. Connections over LAN, Tailscale or to the same machine
never show this notice.

If the environment is on a different address from the page you have open, the
notice opens that address in a new tab instead. Sign in there, come back and
choose **Reconnect**.

## Check Access sign-ins on the host (optional)

Access already stops anyone who has not signed in. As a second check, CMDeck
can refuse any request on your tunnel address that does not carry a valid
Access sign-in, for example if an Access policy is changed by mistake. It is
off by default.

1. In [Cloudflare One](https://one.dash.cloudflare.com/), open your CMDeck
   application under **Applications**, choose **Edit**, and copy the
   **Application Audience (AUD) Tag** from **Additional settings**.
2. Your team domain is `<team>.cloudflareaccess.com`, where `<team>` is the
   team name you chose when you first opened Cloudflare One. You can also enter
   just the team name.
3. On the host, open **Settings → General → Cloudflare Access**. Enter the team
   domain and the AUD tag, then turn on **Check Cloudflare Access sign-ins**.
   The switch is available once the Cloudflare Tunnel address is saved under
   **Settings → Sharing & access**.

While it is on:

- Requests that arrive on the tunnel address need a sign-in token that Access
  issued for this application. Anything else gets `403`.
- Requests over LAN, Tailscale or from the host itself are not checked.
- Webhooks under `/api/hooks` are let through, so the Access **Bypass** for
  webhooks in [Cloudflare Tunnel](./cloudflare-tunnel.md#webhooks) keeps
  working. Each webhook still needs its secret token.
- Access service tokens keep working: Access issues them the same kind of
  sign-in token.
- CMDeck downloads your team's public signing keys from
  `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`, keeps them for
  10 minutes, and fetches them again when Cloudflare rotates its keys. Nothing
  is sent there. While the check is off, nothing is fetched.

If the keys cannot be fetched, tunnel requests are refused until they can. To
recover, turn the check off from a LAN, Tailscale or desktop connection.

The check matches requests by their `Host` header, which `cloudflared` keeps.
If your tunnel's `config.yml` rewrites it with `httpHostHeader`, tunnel requests
no longer match and are not checked.
