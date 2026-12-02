# Stay signed in (Cloudflare Worker, free)

Google only gives long-lived sign-ins through its "authorization code" flow, which needs your OAuth client secret. A static website cannot hold a secret, so this tiny Worker holds it and swaps codes for tokens. The Worker stores nothing and has no database. Cloudflare's free plan allows 100,000 requests a day, far more than needed.

With this on, the app keeps a refresh token on your device and renews the one-hour access token by itself. You sign in once per device.

## A. Get your client secret

1. Google Cloud Console, APIs & Services, Credentials, open your Web OAuth client.
2. Copy the Client secret (or add a new secret). Keep it private. Never put it in the app files.
3. Check the client still has these, exactly:
   - Authorized JavaScript origin: `https://aolmio.github.io`
   - Authorized redirect URI: `https://aolmio.github.io/hsk/`

## B. Create the Worker (browser only, no tools)

1. Sign up free at https://dash.cloudflare.com, then Workers & Pages, Create, Create Worker. Name it `hsk-hub-auth`, click Deploy.
2. Click Edit code, delete the sample, paste the whole of `worker.js`, click Deploy.
3. Open the Worker, Settings, Variables and Secrets, Add:
   - `GOOGLE_CLIENT_ID` (type Text): your client ID
   - `ALLOWED_ORIGIN` (type Text): `https://aolmio.github.io` (no path, no trailing slash; separate several origins with commas)
   - `GOOGLE_CLIENT_SECRET` (type Secret): your client secret
   Click Deploy again after adding them.
4. Copy the Worker address, like `https://hsk-hub-auth.YOURNAME.workers.dev`. Open `https://hsk-hub-auth.YOURNAME.workers.dev/health` in a browser. It should show `{"ok":true,"configured":true}`.

Using the command line instead: edit `wrangler.toml`, then run `npx wrangler deploy` and `npx wrangler secret put GOOGLE_CLIENT_SECRET`.

## C. Tell the app

Either paste the Worker address into Settings, Google sync, "Stay-signed-in helper", or put it in `js/config.js` as `authWorkerUrl` and run `node tools/build.mjs`.

Then sign in once on each device. Google shows the consent screen again, which is how it issues the long-lived sign-in.

## Notes

- Refresh tokens from a published app do not expire after 7 days. They stop only if you remove HSK Hub at https://myaccount.google.com/permissions, change your Google password in some cases, do not use the app for 6 months, or sign in on more than about 100 devices.
- If sync ever says "Sign in again", the refresh token was revoked. Sign in once more.
- To stop using it, clear the helper address in Settings. The app falls back to hourly sign-ins.
