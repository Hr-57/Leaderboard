# Claude Arena — Operations Runbook

This is the day-2 operator's guide: what the system is, how data flows, how
to tune scoring, how to redeploy, and how to fix it when it breaks. For the
web app's own architecture/API details see `README.md` in this repo; this
document also covers the external local pipeline that feeds it, which lives
in a separate directory/repo (`~/Documents/leaderboard/`).

## 1. What it is

**Claude Arena** is an internal, gamified leaderboard that ranks Adiance and
VMukti team members by **Activity Points** derived from their Claude usage
(requests, tokens, product breadth). It is live at
**https://leaderboard.adiancevmukti.com** and sign-in is Google OAuth
restricted to **`@adiance.com`** and **`@vmukti.com`** accounts — everyone
else gets a 403 page. The web app itself does no math; it only renders a
JSON payload pushed to it by a separate local job (see below).

## 2. Architecture / data flow

```
 ┌─────────────────────────────┐          every 15 min (launchd)
 │  Hardik's Mac                │
 │  run_cycle.py                │
 │   1. download_spend_report.py│──GET──▶ claude.ai "Export spend report"
 │      (uses claude.ai session │         endpoint (Team-plan CSV export,
 │       cookies from Chrome /  │         authenticated via session cookie,
 │       Claude Desktop)        │         NOT an API key)
 │   2. leaderboard_push.py     │
 │      - diffs CSV into        │
 │        data/timeseries.jsonl │
 │      - computes Activity     │
 │        Points/tiers/badges/  │
 │        streaks per window    │
 └──────────────┬────────────────┘
                 │ POST /api/ingest
                 │ Authorization: Bearer INGEST_SECRET
                 ▼
 ┌─────────────────────────────┐
 │ DigitalOcean App Platform    │
 │ leaderboard-dashboard (Node/ │◀── GET /api/board, /api/me
 │ Express)                     │    (Google session, domain-restricted)
 │  - stores latest payload     │
 │    (memory + data/latest.json)
 │  - renders public/index.html │
 └──────────────┬────────────────┘
                 ▼
          browsers at
   https://leaderboard.adiancevmukti.com
```

**Why the collector must run on a machine with an org-admin logged into
claude.ai:** the org is on the Claude **Team plan**, which has no analytics
API. The only available data source is the same authenticated CSV export
that a human triggers by clicking "Export spend report" in
Settings → Billing on claude.ai
(`GET https://claude.ai/api/organizations/{ORG_ID}/analytics/spend-report-export`).
`download_spend_report.py` replays that exact call, authenticated with the
operator's own `sessionKey` cookie — it scans every Chromium-family browser
profile (Chrome, Brave, Edge, Arc, Chromium) plus the Claude Desktop
Electron app's cookie store, decrypts each candidate, and uses whichever
`sessionKey` is valid and expires furthest in the future. If nobody with
org-admin (or at least billing-visibility) access is signed into claude.ai
in one of those apps on that Mac, there is nothing to scrape and the cycle
fails at step 1.

`leaderboard_push.py` then:
1. Reads `data/spend_report.csv` (the month-to-date **cumulative** export)
   and diffs it against last cycle's cumulative snapshot
   (`data/prev_cumulative.json`) to get a non-negative per-user,
   per-product delta for *this* cycle only.
2. Appends that delta as one line to `data/timeseries.jsonl`.
3. Aggregates `data/timeseries.jsonl` over each configured trailing window,
   computes points/tier/badges/streak/rank per window, and `POST`s the
   resulting payload to `LEADERBOARD_INGEST_URL` (i.e.
   `https://leaderboard.adiancevmukti.com/api/ingest`) with header
   `Authorization: Bearer <INGEST_SECRET>`.

The dashboard's `/api/ingest` (see `server.js`, `src/ingestAuth.js`) checks
that bearer token with a constant-time comparison, is rate-limited to 20
requests/min, and does only a loose shape check (payload must have a
`windows` object) before storing it in memory and to
`data/latest.json` (`src/store.js`) — it never recomputes anything.

## 3. Scoring & how to tune it

All scoring logic and tunables live in **`leaderboard_push.py`** in the
`~/Documents/leaderboard/` repo, in the `LEADERBOARD_CONFIG` dict and the
`WINDOWS_CONFIG` list near the top of the file. **Editing these takes
effect on the next 15-minute cycle — no dashboard redeploy needed** (the web
app just renders whatever payload it's given).

### Activity Points formula (`compute_points`)

```
base = requests * per_request + (tokens / 1000) * per_1000_tokens
points = round(base * (1 + diversity_bonus_per_extra_product * (max(1, num_products) - 1)))
```

Current values (`LEADERBOARD_CONFIG["points"]`):
- `per_request`: 10 points per request
- `per_1000_tokens`: 1 point per 1,000 tokens (prompt + completion combined)
- `diversity_bonus_per_extra_product`: 0.15 → a **+15% multiplier per
  distinct Claude product used beyond the first** in that window (product
  breadth bonus)

To change the weighting (e.g. make tokens matter more, or reduce the
diversity bonus), edit these three values in `LEADERBOARD_CONFIG["points"]`.

### Tiers (`assign_tiers`, `LEADERBOARD_CONFIG["tier_percentiles"]`)

Tiers are **percentile-based on rank position within each window's active
(points > 0) members**, not absolute point cutoffs — with token-scale
scores, absolute thresholds pinned almost everyone into the top tier. For a
member at rank `r` among `N` active members, `p = r / N`, and the first
cutoff (in ascending order) with `threshold >= p` wins:

| Tier | Percentile cutoff |
|---|---|
| Legendary | 0.05 |
| Diamond | 0.15 |
| Platinum | 0.30 |
| Gold | 0.50 |
| Silver | 0.75 |
| Bronze | 1.00 (catch-all) |

Special case: **rank 1 is always Legendary** regardless of `N` (the
"champion rule"), and anyone with 0 points in that window is always Bronze.
To change tier boundaries or names, edit the `tier_percentiles` list — it
must stay in ascending cutoff order.

### Time windows (`WINDOWS_CONFIG`)

```python
WINDOWS_CONFIG = [
    ("1h", 3600), ("6h", 21600), ("24h", 86400),
    ("7d", 604800), ("30d", 2592000), ("all", None),
]
```

Each window is independently aggregated, ranked, tiered, and badged. Add,
remove, or resize a window here; the dashboard frontend reads whatever keys
are present under `payload.windows` — nothing is hardcoded there beyond
friendly labels (per `README.md`'s ingest contract).

### Badges (`apply_badges`, `LEADERBOARD_CONFIG["badge_thresholds"]`)

| Badge | Condition |
|---|---|
| Crown (`#1`) | `rank == 1` in that window |
| Polyglot | `len(products) >= polyglot_min_products` (default 3) |
| Century | `requests >= century_min_requests` (default 100) |
| On Fire | `streakDays >= onfire_min_streak_days` (default 7) |
| Rocket (`Top Mover`) | the single member with the largest positive
  `delta` (rank improvement vs. the previously pushed payload for that
  window) — at most one per window, only if some positive delta exists |

To change thresholds, edit `LEADERBOARD_CONFIG["badge_thresholds"]`.

### Streaks (`streak_days_for`, `active_days_per_user`)

A user is "active" on a calendar day (UTC) if they had `>0` requests in any
product on a timeseries record dated that day. Streak = consecutive days
ending today with activity, walking backward until a gap is found.

### Spend visibility (`SHOW_SPEND`)

Net spend is only included in the pushed payload's member records when the
env var `SHOW_SPEND=true` in `~/Documents/leaderboard/.env` — **default is
`false`** (per the current `.env.example`), i.e. spend is hidden from the
board even though the domain-restricted viewers are internal staff. To
show spend, set `SHOW_SPEND=true` in `.env`; it takes effect on the next
cycle, no redeploy.

## 4. How to redeploy

### 4a. Dashboard code changes (this repo, `leaderboard-dashboard`)

The DigitalOcean App Platform spec (`.do/app.yaml`) has
`deploy_on_push: true` on the `web` service, tracking `main` of
`hardiksa/leaderboard-dashboard`. Normal flow:

```bash
git add -A && git commit -m "..." && git push origin main
```

DigitalOcean picks up the push and redeploys automatically — no manual
step needed.

To force a redeploy without any code change (e.g. to pick up a changed env
var, or just re-run the build):

```bash
doctl apps create-deployment f911a095-b208-4d7c-bde7-178bce63df1f
```

To watch deployment status:

```bash
doctl apps get f911a095-b208-4d7c-bde7-178bce63df1f
```

### 4b. Environment/secret changes

For rotating `INGEST_SECRET`, `SESSION_SECRET`, `GOOGLE_CLIENT_ID`, or
`GOOGLE_CLIENT_SECRET` (all declared `type: SECRET` in `.do/app.yaml` with a
committed `PLACEHOLDER` value — real values are never committed):

- **Console path**: DigitalOcean → Apps → `leaderboard-dashboard` →
  Settings → `web` component → Environment Variables → edit → Save (this
  triggers a redeploy automatically).
- **CLI path**: `doctl apps update f911a095-b208-4d7c-bde7-178bce63df1f --spec <file>`.
  When pulling the current spec with `doctl apps spec get`, secret-type env
  values come back as encrypted refs like `EV[1:...:...]` — **leave those
  untouched** when editing and re-applying the spec; only replace the value
  if you're intentionally rotating that secret (set it to the new plaintext
  once, DO re-encrypts it on apply).

If you rotate `INGEST_SECRET` here, you **must** also update
`INGEST_SECRET` in `~/Documents/leaderboard/.env` on the collector Mac (and
matching `LEADERBOARD_INGEST_URL` if the ingest URL itself ever changes) or
every push from the local pipeline will start failing with 401s.

**Security note**: `.env`, `data/`, and `logs/` are gitignored in both
repos. Never commit real secret values; the committed `.do/app.yaml` only
ever contains `PLACEHOLDER`.

## 5. Operating the local routine

The collector runs as a macOS LaunchAgent,
`~/Documents/leaderboard/com.hardik.leaderboard-analytics.plist`, label
`com.hardik.leaderboard-analytics`, invoking
`.venv/bin/python run_cycle.py` from `~/Documents/leaderboard/` every
**900 seconds (15 minutes)**, with `RunAtLoad` also true.

Check it's loaded and running:

```bash
launchctl list | grep leaderboard-analytics
```

Logs:
- stdout: `~/Documents/leaderboard/logs/launchd.out.log`
- stderr: `~/Documents/leaderboard/logs/launchd.err.log`

Each cycle logs one summary line from `run_cycle.py`, e.g.
`[run_cycle] ts=... download=OK msg='...' | leaderboard=OK msg='...'`.

Pause the routine:

```bash
launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/com.hardik.leaderboard-analytics.plist
```

Resume it:

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.hardik.leaderboard-analytics.plist
```

Run one cycle manually (useful after fixing a broken session, or to test a
scoring change immediately instead of waiting up to 15 min):

```bash
cd ~/Documents/leaderboard
.venv/bin/python run_cycle.py
```

To dry-run just the scoring stage without pushing (prints a top-5-per-window
summary table and writes `data/last_payload.json` but does not POST):

```bash
.venv/bin/python leaderboard_push.py --dry-run
```

To change the interval (e.g. hourly instead of every 15 min), edit
`StartInterval` in the `.plist` (900 → 3600), then bootout + bootstrap it
again so launchd picks up the change (editing the file alone does not
reload a running agent).

## 6. Troubleshooting

**(a) claude.ai session expired → pushes/pulls fail with HTTP 401/403**
`download_spend_report.py` exits non-zero and `run_cycle.py` logs
`download=FAIL(code=1)` and **skips** the scoring/push step entirely (stale
data is intentionally preferred over pushing from an unreadable refresh —
see the docstring in `run_cycle.py`). Fix: on the collector Mac, open
claude.ai in Chrome (any profile) or the Claude Desktop app and sign in as
an org member with billing/analytics visibility. No config change is
needed — the collector automatically re-scans every browser/Electron
cookie store on the next cycle and picks whichever `sessionKey` is valid
and expires furthest out. If a macOS Keychain prompt appears
("... wants to access ... Safe Storage"), approve it with **Always Allow**
or every cycle will re-prompt.

**(b) Leaderboard shows "warming up"**
`getPayload()` in `src/store.js` returned `null` — no payload has ever been
received (fresh deploy with no `data/latest.json` yet) or the app just
restarted before the next 15-minute push landed. It self-resolves within
one cycle once the local pipeline successfully pushes; the frontend
(`public/app.js`) polls and clears the state automatically.

**(c) A user can't sign in**
Confirm their email ends in `@adiance.com` or `@vmukti.com` — anything else
is rejected by design in `server.js`'s `/auth/callback`
(`email_verified === true && domain ∈ ALLOWED_DOMAINS`) and shown
`public/403.html`. There is no per-user allowlist beyond domain; if the
domain is right and it still fails, check `GOOGLE_CLIENT_ID`/
`GOOGLE_CLIENT_SECRET` and the authorized redirect URI on the Google OAuth
client.

**(d) Data looks stale / a user's numbers seem off for a day or two**
The underlying claude.ai spend export itself lags (typically ~4–24h) and
can be **revised for up to ~30 days** after the fact — this is upstream
Anthropic billing behavior, not a bug in the pipeline. `payload.dataThroughAt`
(surfaced via `/api/board`) reflects when the CSV was last successfully
refreshed. Also: the `1h`/`6h` (and to a lesser extent `24h`) windows only
have real history from whenever `data/timeseries.jsonl` collection started
(`payload.collectionStartedAt`) — a freshly reset pipeline will show
`coverage: "partial"` on short windows until enough cycles have accumulated
to fully cover them (see `build_payload()`'s `coverage` logic in
`leaderboard_push.py`).

## 7. Key facts

| Fact | Value |
|---|---|
| Live URL | https://leaderboard.adiancevmukti.com |
| DigitalOcean App ID | `f911a095-b208-4d7c-bde7-178bce63df1f` |
| Dashboard repo | github.com/hardiksa/leaderboard-dashboard (branch `main`) |
| Local pipeline dir | `~/Documents/leaderboard/` (not a pushed repo target for the dashboard) |
| App Platform region | `blr1` (Bangalore) |
| Google OAuth client | "Claude Arena Leaderboard", project **ArcisAI-IoT-Platform**, type External, status Published |
| Allowed sign-in domains | `adiance.com`, `vmukti.com` |
| Push cadence | every 15 min (launchd `StartInterval: 900`) |
| Ingest endpoint | `POST /api/ingest`, `Authorization: Bearer INGEST_SECRET` |
