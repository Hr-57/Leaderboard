# Claude Arena — Adiance x VMukti Leaderboard

An internal, gamified leaderboard for Claude usage across Adiance and VMukti.
Members rank by **Activity Points**. It runs at
https://leaderboard.adiancevmukti.com and is restricted to `@adiance.com` and
`@vmukti.com` Google accounts.

## ⚠️ Pending / Next Steps (as of this local dev build)

This local copy currently runs with `DEV_AUTH_BYPASS=1` (see [Security
notes](#security-notes)) — real Google sign-in is **not yet wired up locally**,
and every visitor is auto-recognized as a fake `hardik@vmukti.com` session.
`ADMIN_EMAILS` is set to `hardik@vmukti.com` only.

**Before this goes further than local testing:**
1. **Turn off `DEV_AUTH_BYPASS` and wire up a real Google OAuth client** for
   whichever environment this runs in next. Two ways to get the client
   credentials, either works:
   - Reuse the existing production OAuth client (project
     **ArcisAI-IoT-Platform**, client name **"Claude Arena Leaderboard"**) by
     adding an extra **Authorized redirect URI** for the new environment,
     alongside the existing
     `https://leaderboard.adiancevmukti.com/auth/callback` entry — needs
     someone with access to that GCP project (currently only
     `hardik@vmukti.com`).
   - Or create a fresh, dedicated OAuth client (Google Cloud Console → OAuth
     consent screen → Web application credential) — doesn't require access to
     the existing project, but is a separate client to maintain.
2. **Add `hr@adiance.com` to `ADMIN_EMAILS`** once real login is live, so both
   `hardik@vmukti.com` and `hr@adiance.com` have admin access — see
   [Environment variables](#environment-variables).

Both of these were intentionally deferred until this local build is fully
tested and reviewed with Hardik, rather than done blind.

## Architecture: this app is a renderer, not a calculator

**All leaderboard math (points, ranks, tiers, badges, streaks, thresholds)
lives in a separate, external "pusher" job** that runs on its own schedule
(every ~15 minutes) and `POST`s a ready-to-render JSON payload to
`/api/ingest`. This app:

1. Authenticates the pusher on ingest (shared-secret bearer token).
2. Stores the latest payload (in memory + `./data/latest.json` on disk).
3. Authenticates viewers via Google OAuth (domain-restricted).
4. Serves + renders the stored payload. It never fetches, computes, or
   recomputes any ranking data itself.

If the numbers on the board look wrong, the bug is almost certainly in the
external pusher, not here.

```
pusher job  --POST /api/ingest (Bearer INGEST_SECRET)-->  this app  <--GET /api/board (Google session)--  browser
```

## Durable storage + admin settings

The latest ingested payload and the admin settings below both live in
**durable storage** (`src/storage.js`) instead of only in memory:

- In production, that's **DigitalOcean Spaces** (S3-compatible), configured
  via `SPACES_KEY` / `SPACES_SECRET` / `SPACES_BUCKET` / `SPACES_REGION` /
  `SPACES_ENDPOINT`. This is what makes standings and admin edits survive a
  redeploy or restart on App Platform's ephemeral filesystem.
- Locally, when those env vars aren't set, it falls back to JSON files under
  `./data/` (gitignored) - no Spaces bucket needed for dev.

**Admin settings** (board title, spend visibility, hidden members, display
name overrides, season start, and scoring/tier knobs) are edited at `/admin`
by anyone in `ADMIN_EMAILS` (comma-separated, case-insensitive) and persisted
to storage as `admin-settings.json`. Two consumers read them:

1. **The external pusher/collector** fetches them via `GET /api/settings`
   (same Bearer `INGEST_SECRET` auth as ingest, or an admin session) and is
   expected to apply them on its own ~15-minute cycle - this is where
   scoring/tier changes actually take effect.
2. **This app**, at render time, applies the safety-net subset (hidden
   members, name overrides, spend visibility, board title) to `GET
   /api/board` so an admin edit is visible immediately on refresh instead of
   waiting for the next collector push.

## Ingest contract

`POST /api/ingest`, header `Authorization: Bearer <INGEST_SECRET>`, body:

```json
{
  "generatedAt": "2026-07-20T12:34:56Z",
  "dataThroughAt": "2026-07-20T12:30:00Z",
  "collectionStartedAt": "2026-07-20T12:13:00Z",
  "windows": {
    "7d": { "coverage": "full", "members": [ /* ... */ ] }
  }
}
```

The set of window keys under `windows` (`1h`, `6h`, `24h`, `7d`, `30d`, `all`,
or any others) is treated as the source of truth by the frontend — nothing is
hardcoded beyond friendly labels. `coverage: "partial"` renders a small
"history still building" pill. The shape is validated loosely (only that
`windows` is an object) so extra fields never break ingestion.

## Environment variables

See `.env.example` for the full list with placeholder values. Required for a
real deployment:

| Variable | Purpose |
|---|---|
| `PORT` | Port to listen on (DO sets this; defaults to `8080` locally) |
| `INGEST_SECRET` | Bearer token the pusher job must send |
| `SESSION_SECRET` | Signs the viewer session cookie |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth 2.0 web client |
| `OAUTH_REDIRECT_URL` | Must match an authorized redirect URI on the Google client |
| `ALLOWED_DOMAINS` | Comma-separated list of allowed sign-in email domains |
| `PUBLIC_BASE_URL` | Public URL of this deployment |
| `ADMIN_EMAILS` | Comma-separated list of emails allowed into `/admin` |
| `SPACES_KEY` / `SPACES_SECRET` / `SPACES_BUCKET` / `SPACES_REGION` / `SPACES_ENDPOINT` | DigitalOcean Spaces credentials for durable storage. All five must be set to use Spaces; omit any of them to fall back to local disk (dev only). |

## Local development

```bash
npm install
cp .env.example .env   # then fill in real values
npm start
```

The server listens on `PORT` (default `8080`). Visiting `/` redirects
unauthenticated users to `/login`; `/healthz` is always public.

To test ingest locally without Google OAuth:

```bash
curl -X POST localhost:8080/api/ingest \
  -H "Authorization: Bearer $INGEST_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"generatedAt":"2026-07-20T00:00:00Z","windows":{"7d":{"coverage":"full","members":[]}}}'
```

`/api/board` and `/api/me` require a signed-in session, so exercising the full
viewer flow locally requires either real Google OAuth credentials or manually
seeding `req.session.user` for a dev-only bypass (not included here on
purpose — keep prod auth code paths honest).

## DigitalOcean App Platform deployment

Deployment is spec'd in `.do/app.yaml`:

- One `service` named `web`, sourced from the private GitHub repo
  `hardiksa/leaderboard-dashboard` on `main`, `deploy_on_push: true`.
- `build_command: npm ci`, `run_command: node server.js`, `http_port: 8080`.
- `instance_size_slug: basic-xxs`, `instance_count: 1` — kept at 1 instance
  deliberately: the payload store is in-memory + local disk, so multiple
  instances would each hold their own (possibly stale) copy with no shared
  state. If this ever needs to scale beyond one instance, move the store to
  a shared backend (Redis/Postgres/DO Spaces) first.
- `health_check.http_path: /healthz`.
- `region: blr1` (Bangalore — team is India-based).
- `domains`: `leaderboard.adiancevmukti.com` as the `PRIMARY` domain. Point a
  `CNAME` (or `A`/`ALIAS`, per DO's instructions for your DNS provider) at the
  app once DO validates the domain.
- All secret-bearing envs (`INGEST_SECRET`, `SESSION_SECRET`,
  `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`) are declared with
  `type: SECRET` and a `PLACEHOLDER` value in the committed spec — set the
  real values in the DO App Platform dashboard (or via `doctl apps update`
  with a filled-in spec) at deploy time. Never commit real secrets.

### Wiring up Google OAuth

1. In Google Cloud Console, create an OAuth 2.0 **Web application** client.
2. Add `https://leaderboard.adiancevmukti.com/auth/callback` as an authorized
   redirect URI.
3. Set `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` in the DO app's env vars.
4. `ALLOWED_DOMAINS` gates who can actually get in (`hd` claim from Google is
   used only as a UX hint on the consent screen — the real authorization
   decision is `email_verified === true && domain ∈ ALLOWED_DOMAINS`, checked
   server-side in `/auth/callback`).

## Security notes

- `/api/ingest` auth is a constant-time comparison against `INGEST_SECRET`
  (separate from viewer auth entirely) and is lightly rate-limited.
- Session cookie is `httpOnly`, `sameSite: lax`, and `secure` in production
  (`app.set('trust proxy', 1)` so DO's proxy-terminated HTTPS is respected).
- Secrets and tokens are never logged.
- Content-Security-Policy is locked to `'self'` for scripts; every script is
  an external file (`app.js`, `confetti.js`, `theme-init.js`, `login.js`) —
  no inline `<script>`. Styles allow `'unsafe-inline'` since the UI sets a
  few colors/widths (avatar color, tier chip color, progress bar fill) via
  JS-driven inline styles.
- `DEV_AUTH_BYPASS=1` (checked in `src/requireAuth.js` and the `/` route in
  `server.js`) skips Google sign-in entirely and treats every request as a
  fake `hardik@vmukti.com` viewer. It defaults OFF and is DEV ONLY — never
  set it in `.do/app.yaml` or any deployed environment.

## Project layout

```
server.js                Express app: routes, middleware, boot
src/storage.js             Durable JSON storage abstraction (Spaces or disk)
src/store.js               In-memory payload cache backed by storage.js
src/settings.js             Admin settings schema, validation, persistence
src/ingestAuth.js          Bearer-secret auth (+ reusable check) for /api/ingest and /api/settings
src/requireAuth.js         Session-required middleware for viewer APIs
src/requireAdmin.js         ADMIN_EMAILS allowlist gating for admin routes
src/googleAuth.js          Google OAuth2Client wrapper (auth URL, token
                           exchange, ID token verification)
public/login.html          Sign-in screen
public/index.html          Leaderboard SPA shell
public/admin.html           Admin panel (board/members/season/scoring)
public/admin.js             Admin panel logic
public/403.html            "Access restricted" page for wrong-domain accounts
public/admin-403.html       "Not authorized" page for non-admin /admin visits
public/styles.css          Full design system (theme-aware, responsive)
public/app.js              Leaderboard rendering + polling logic
public/confetti.js         Self-contained canvas confetti (no CDN)
public/theme-init.js       Applies saved theme before first paint
public/login.js            Shows a sign-in error banner from ?error=
data/                      Local-dev fallback storage (gitignored, created at runtime)
```
