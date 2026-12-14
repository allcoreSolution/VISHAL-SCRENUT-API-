# OnScrewNuts Backend

Node.js 22 · Express 5 · MongoDB Atlas (Mongoose, transactions) · JWT · optional Redis (required in production).

All routes live under `/api/v1`. Responses: `{ success, message, data }` / `{ success:false, message, errors:[{code,...}] }`.

## 1. Run locally

```bash
npm install                      # if npm is broken on Windows:
# node "C:\Program Files\nodejs\node_modules\npm\bin\npm-cli.js" install
cp .env.example .env             # then fill in values (see below)
npm run seed                     # shop catalog + remote config defaults
npm run dev                      # http://localhost:4000/health
npm test                         # integration tests (downloads a MongoDB binary on first run)
```

Minimal local `.env`: `MONGODB_URI` (an Atlas dev cluster, or a local **replica-set** mongod), plus
`ALLOW_MOCK_IAP=true`, `ALLOW_MOCK_AD_TOKENS=true`, `ALLOW_DEV_GOOGLE_TOKENS=true` for offline testing.
A standalone `mongod` has no transactions and is refused unless you set `ALLOW_STANDALONE_MONGO=true` (dev only).

## 2. MongoDB Atlas setup

1. Create a cluster (use **M10+** for production; M0 is fine for development). Atlas clusters are replica sets, so transactions work.
2. *Database Access* → add a user with `readWrite` on the `onscrewnuts` database only (least privilege).
3. *Network Access* → allow only your server's egress IPs (not `0.0.0.0/0` in production).
4. *Connect → Drivers* → copy the `mongodb+srv://` URI into `MONGODB_URI` (as a secret in your host, never in git).
5. Enable *Cloud Backup* and alerts (connections, replication lag, disk).

## 3. Production checklist

The server **exits at start-up** if any of these are wrong (see `tests/env.test.js`):

- `MONGODB_URI` real remote cluster; JWT/IAP secrets ≥ 32 chars, not placeholders, and distinct
- `REDIS_URL`, `GOOGLE_CLIENT_IDS`, Play service account, `RTDN_*`, `ADMOB_AD_UNIT_IDS` set
- `CORS_ORIGIN` not `*`; `ALLOW_MOCK_IAP`, `ALLOW_MOCK_AD_TOKENS`, `ALLOW_DEV_GOOGLE_TOKENS`, `ALLOW_STANDALONE_MONGO` all off
- Admin keys ≥ 32 chars (`ADMIN_API_KEYS=alice=...,bob=...`)

Deploy with the included `Dockerfile` (non-root, healthcheck). Probes: `GET /health/live` (liveness), `GET /health/ready` (DB + Redis).
Put it behind HTTPS (the app trusts one proxy hop: `trust proxy = 1`). CI: `.github/workflows/ci.yml`.

Promote an admin player: `npm run admin:promote -- <userId|email>`.

### Google Play side
- Service account with **Android Publisher** access in Play Console (API access).
- **RTDN**: create a Pub/Sub topic + *push* subscription to `https://<host>/api/v1/iap/rtdn`, enable OIDC auth with a service account;
  set `RTDN_PUSH_AUDIENCE` (the audience you configured) and `RTDN_PUSH_SERVICE_ACCOUNT` (that account's email). Refunds then claw back coins.
- **AdMob SSV**: in the rewarded ad unit enable SSV with callback `https://<host>/api/v1/ads/ssv-callback`.

## 4. Security model (what the server enforces)

| Area | Rule |
|---|---|
| Economy | Clients never send balances. Every credit/debit goes through an atomic, conditional wallet update + immutable ledger with unique idempotency keys. No negative balances. |
| Progress | `PUT /player/sync` accepts only preferences + a queue of offline *level-won events*. Unlocks, stars, highest level are derived by server replay. Legacy fields are ignored and echoed in `ignoredClientFields`. |
| Level wins | `/start` is mandatory; server measures elapsed time (min duration per level, no inflated durations); one live session; replays pay only for newly earned stars; daily cap on brand-new level wins; strikes → removal from leaderboards. Tunables: `ANTI_CHEAT` in `src/config/economy.js`. |
| Guests | `deviceId` + server-issued `deviceSecret`. Google linking needs a bearer token or deviceId+secret. |
| Tokens | Refresh tokens hashed, single-use, atomically rotated, reuse detection revokes the whole family (10 s grace for double-sends). |
| IAP | Package from server config; productId and account binding checked; credited in a transaction, then consumed/acknowledged (retried); restore credits un-credited tokens; refunds via RTDN claw back; receipts survive account deletion (anonymised). |
| Ads | SSV signature over the raw query; token bound to player, purpose (`custom_data`), ad unit allow-list, and ≤30 min old; consumed exactly once. |
| Admin | Named API keys or admin JWT; per-call grant caps; typed/whitelisted remote config; everything written to `adminauditlogs`. |
| Idempotency | `Idempotency-Key` header: claim-then-execute; concurrent duplicates run once; replays are verbatim; key reuse with a different body → 422. |

## 5. Flutter integration changes (breaking, required)

1. **Guest login**: store `data.deviceSecret` (returned once) in secure storage; send `{deviceId, deviceSecret}` on every later `POST /auth/guest`. (Optionally send `integrityToken` with nonce `base64url(sha256(deviceId))` if `PLAY_INTEGRITY_ENFORCE=true`.)
2. **Google link**: send `Authorization: Bearer <guest token>` or `deviceId`+`deviceSecret`.
3. **Levels**: always `POST /levels/:n/start` first and send the `sessionId` to `/complete`. Rewards come from the response; replays may legitimately return 0 coins.
4. **Sync**: send `{ clientSyncVersion, soundEnabled, hapticsEnabled, selectedThemeId, events:[{eventId(uuid), levelNumber, stars, durationSec, usedBooster, peakWaitingUsed, occurredAt(ISO)}] }`. Remove events from your outbox once they appear in `accepted`, `duplicates` or `rejected` (retry only those with `retryable:true`). Overwrite local state with `data.state`.
5. **Billing**: pass `profile.iapAccountId` (from `GET /player/state`) as `obfuscatedAccountId` when launching the purchase; call `/iap/verify-google` and only then finish the purchase. On start-up send un-finished purchases to `/iap/restore`.
6. **Rewarded ads**: set `ServerSideVerificationOptions(userId: <player id>, customData: 'double_reward' | 'acquire_booster' | 'unlock_level' | 'unlock_tier' | 'revive' | 'unlock_theme')`; use the ad's SSV `transaction_id` as `adRewardToken`. The server waits up to ~2.5 s for the SSV callback.
7. Send `Idempotency-Key: <uuid>` on every economy POST and reuse it when retrying.

## 6. Known limits / not included
- Anti-cheat validates timing, progression and rates, not actual gameplay (the server cannot see the board). Use the strike data + `AnalyticsEvent`s to tune thresholds.
- Error tracking (e.g. Sentry), metrics dashboards and Atlas/host provisioning are environment-specific and not part of this repo.
- Play "voided purchases" polling is not implemented; refunds rely on RTDN being configured.
