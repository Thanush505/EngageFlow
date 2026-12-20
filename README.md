# EngageFlow 4.2

Instagram comment and DM automation for a single business account. Runs on a Cloudflare Worker with D1. Includes the dashboard, follow checks, link tracking, reminders and installable app icons.

## Build and test

Use Python 3 and Node.js 24. No package installation is required.

```sh
python3 build.py
node test/worker.mjs
```

Edit the files under `src/` and rebuild before committing. The build combines the Worker, automation logic, dashboard and embedded icon assets into `dist/worker.mjs`. Tests use simulated Meta responses and an in-memory SQLite database.

## Deploy

1. Back up the current Worker and preserve its D1 binding named `DB`. For a different deployment, update the HTTPS origin in `src/worker.mjs` and the test fixture, including the trailing slash. Rebuild and register that redirect with Meta.
2. Configure `IG_ACCOUNT_ID` as a numeric string and set both `META_APP_ID` and `META_CONFIG_ID`. Alternatively, omit the app ID and provide the full Meta OAuth URL in `META_LOGIN_URL`.
3. Store `META_APP_SECRET`, `OWNER_PASSWORD`, `VERIFY_TOKEN` and `TOKEN_KEY` as separate Cloudflare secrets. Use at least 20 printable ASCII characters for the owner password and at least 32 random characters for the encryption key. Changing the key requires reconnecting the account. Never commit credentials or database exports.
4. Deploy `dist/worker.mjs` as a module Worker. For a new account, sign in as `owner` at `/connect`, then check `/verify`. Configure Meta webhooks at `/webhook` for comments, messages and messaging postbacks.
5. Open `/automation`. Existing rules keep their modes. New rules default to Live and require explicit authorization. Choose Test for a dry run. Use `/events` for webhook diagnostics.

Optional reminders require a Cron Trigger such as `*/5 * * * *`. Tracked URLs redirect through this Worker, so keep the origin and D1 database available. Install the app from the dashboard to use the supplied icons.
