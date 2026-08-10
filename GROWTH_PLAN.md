# Claude Arena — Growth Features + TMS Integration: Implementation Plan

Status: DRAFT for approval (2026-07-21). Nothing below is built yet.

## 1. Goal
Turn the leaderboard from "who used Claude most" into a growth engine that (a) makes competition sticky, (b) **steers usage toward real business outcomes** by blending Claude usage with **TMS task completion**, and (c) drives **breadth of adoption** across Adiance/VMukti.

## 2. Current system (recap)
- Dashboard (Node/Express + vanilla SPA) on DO App Platform, Google-auth-gated (@adiance/@vmukti), admin panel, durable settings/state in DO Spaces.
- Collector (cross-platform Python, every 15 min) pulls the claude.ai spend export → daily time-series → Activity Points → pushes payload the dashboard renders. Windows: Yesterday / 7d / 30d / All.
- Admin settings (in Spaces, fetched by collector): excludedEmails, displayNameOverrides, showSpend, seasonStartDate, scoring, tierPercentiles, boardTitle.

## 3. Architecture change: add TMS as a second data source
Today the collector has ONE source (claude.ai usage). We add a SECOND: **TMS task-completion data**. Each cycle the collector will:
1. Pull Claude usage (existing).
2. Pull **TMS**: (a) user→department mapping, (b) per-user tasks-completed-in-range.
3. Blend into a combined score + attach `department`, per-window `tasksCompleted`, quest progress.
4. Push the enriched payload. The dashboard renders departments, quests, goal meter, etc.

The **join key is email** (TMS `User.email` ↔ Google-login email). This must align — see §4.

## 4. CRITICAL prerequisite — email alignment
Team-vs-Team, quests, and TMS-blended scoring all rely on matching a TMS user to a leaderboard member **by email**. If TMS emails are the same @adiance.com/@vmukti.com addresses used for Claude/Google login, everything joins cleanly. **This must be verified before Phase 2** (a read-only check with the TMS team, or one read-only DB query). If some users differ, we add an email-alias map in the admin panel.

## 5. TMS integration plan (TMS-side work)
TMS = Node/Express + MongoDB (Mongoose), JWT-cookie auth, no API-key/service mechanism today. `Department` is first-class (Organization→Department→Project→Task; `User.department` is an array). `Task.status` has `Done` but **no `completedAt`**; the authoritative completion event is in **`TaskLog`** (`action:'status_changed', newValue:'Done', performedAt, performedBy`).

**5.1 New read-only endpoint (additive, low blast radius):**
```
GET /api/integrations/leaderboard-stats?from=YYYY-MM-DD&to=YYYY-MM-DD[&departmentId=]
Auth: x-api-key header == LEADERBOARD_API_KEY (new env)  ← NOT the cookie-JWT
Returns per user: { userId, name, email, department:[{_id,name}], completedCount, createdCount }
```
Implementation: MongoDB aggregate over `TaskLog` (`status_changed`→`Done`, `performedAt` in range) → `$lookup` tasks → credit `assignedUsers` → `$group` by user → `$lookup` users/departments. This mirrors the existing `getAllUsersTaskCounts` aggregation, just date-bounded on the completion event instead of current status. Additive controller fn + one route line; touches no existing behavior.

**5.2 Machine auth:** add a tiny `x-api-key` middleware applied ONLY to this route, matched against a new `LEADERBOARD_API_KEY` env var. (Avoid the hacky "service logs in via /auth/login and juggles a JWT cookie" path.)

**5.3 Department mapping:** already available via existing `GET /departments` + `GET /departments/:id/users` (or `/auth/users` with department populated) — no new endpoint needed for dept mapping itself, but the leaderboard-stats endpoint can also return department inline to save calls.

**5.4 Product decision — who gets credit for a completion?** **DECIDED (2026-07-21): credit the task's `assignedUsers`, split evenly if multiple** (reflects ownership), not `TaskLog.performedBy`.

**5.5 Deployment / prod safety (live system!):** all TMS changes ship as a **PR to `arcis-tms-backend`**, reviewed + merged by whoever owns that repo, deployed via their existing process to `tms.arcisai.io`. Changes are read-only + additive (new endpoint, new middleware, new env) — no migrations, no writes, no touching existing routes. I will not SSH/modify prod directly.

**5.6 Incidental findings to hand to the TMS team (separate from this work):**
- `GET /api/admin/getOverdueTasks` appears to have **no auth middleware** — publicly reachable. Worth locking down.
- `pdfs/` (real uploaded invoices/files) is **committed to the repo** despite being in `.gitignore` (added later) — should be purged from history.

## 6. Feature plan (phased)

### Phase 1 — Engagement mechanics (leaderboard-only; Team-vs-Team needs dept data)
- **Weekly Seasons + Champion** — auto season boundary (e.g., Mon 00:00 IST); crown the week's winner; persist a "Hall of Fame" of past champions in Spaces. Extends existing `seasonStartDate`. *LB-only.*
- **Rising Star / Biggest Mover** — we already compute per-window rank delta; add a spotlight card for the biggest weekly climber. *LB-only.*
- **Achievements & milestones** — expand the badge set (first 100 reqs, 1M tokens, all-products, N-day streaks, first task completed) + progress bars to next milestone. Persist earned achievements per user in Spaces. *LB-only (task-based ones need Phase 2).* 
- **Team vs Team (by department)** — group members by TMS department; department leaderboard (sum/avg points), department podium. *Needs §5.3 dept mapping.*

### Phase 2 — Growth-aligned direction (needs TMS task data)
- **TMS integration** (the §5 endpoint + collector fetch). *Foundation for the rest of Phase 2.*
- **Weighted / blended scoring** — admin-tunable weights: Claude usage points + **task-completion points** (e.g., X points per TMS task Done), and per-product weights. Steers behavior toward shipping. Stored in admin settings. *LB + TMS.*
- **Weekly Quests** — admin-defined themed missions with measurable targets pulled from TMS (e.g., "Ship Week: dept completes ≥ N tasks", "Sales Sprint: ≥ N tasks in the Sales project done") + Claude-usage targets (e.g., "use Claude Code ≥ N times"). Completion = bonus points + a badge. Quests defined in the admin panel (name, window, metric, target, reward). *LB + TMS.*
- **Company goal meter** — a shared progress bar toward an org target (e.g., "12,000 tasks shipped this quarter" and/or "X hours saved"), aggregated from TMS completions + Claude usage. Everyone contributes. *LB + TMS.*

### Phase 3 — Recognition & adoption
- **Real stakes / rewards** — admin marks monthly winners (#1, most-improved), assigns "AI Champion" title/badge; a recognition panel + Hall of Fame. Fulfillment (gift card/comp day) is manual/offline. *LB-only.*
- **Leadership / adoption view** — admin-only page: active vs dormant members, per-department adoption %, "dormant list" to nudge. Uses usage + TMS presence. *LB (+ dept from TMS).* 
- **Onboarding quests** — a starter path for new/low-usage users (try Claude Code, first task, first 50 reqs) with quick-win badges to pull laggards in. *LB (+ TMS for task steps).* 
- **Weekly digest email** — email to the org: standings, biggest movers, prompt-of-the-week, who to learn from. Needs an email-send mechanism (SMTP/SendGrid/SES) + a scheduled job. *New infra (email).* 

(Dropped per your call: Slack shoutout bot.)

## 7. Data model changes
- **Collector**: new `tms_client.py` (fetch dept map + completions via §5 endpoint, x-api-key from env); extend scoring to blend task points; compute per-window `tasksCompleted`, `department`, quest progress, achievements, season attribution.
- **Payload**: add per member `department`, `tasksCompleted` (per window); add top-level `departments` (rollup), `quests` (definitions + progress), `goalMeter` (target + current), `season` (id, start/end, champion), `achievements`. Dashboard renders these.
- **Admin settings (Spaces)**: add `departmentsConfig`/email-alias map, `scoringWeights` (usage vs task, per-product, per-task points), `quests[]`, `goalTargets`, `seasonSchedule`, `rewardWinners`/hall-of-fame, `emailDigest` config.
- **Dashboard**: new views — department leaderboard/toggle, quests panel, goal meter, achievements on the personal card, admin sections for quests/weights/goals/rewards, adoption view, onboarding path.

## 8. Sequencing & dependencies
| Phase | Depends on | External dependency |
|---|---|---|
| 1 (engagement + Team-vs-Team) | dept mapping (§5.3, existing TMS endpoints + API key) | TMS API key + email-alignment check |
| 2 (quests, weighted, goal meter) | §5.1 new TMS endpoint merged + deployed | **PR review/merge on arcis-tms-backend** |
| 3 (rewards, adoption, onboarding) | Phase 1–2 data | email-send infra (digest only) |

The **critical-path external dependency** is the TMS backend PR (§5.1/5.2) — it gates all of Phase 2. Phase 1 can start immediately once we have dept data (which may itself just need an API key + the email-alignment check).

## 9. Risks & open decisions
- **Email alignment** (join key) — must verify TMS emails == login emails. Mitigation: alias map.
- **TMS PR merge** — needs someone with merge rights on `Adiance-Technologies/arcis-tms-backend`; timeline depends on their review.
- **Credit attribution** — assignedUsers vs performedBy (§5.4).
- **Prod safety** — TMS changes are additive/read-only; ship via PR + their deploy, not direct.
- **Email infra** — the weekly digest needs an email provider; pick one (SES/SendGrid/SMTP) or defer digest.
- **Scoring balance** — blending usage + task points needs tuning so neither dominates; all weights admin-tunable + we watch real data.
- **Quest definition ownership** — who authors weekly quests (admin panel; likely you/HR).

## 10. Open questions for you (blockers to confirm before Phase 2)
1. **Do TMS user emails match the @adiance.com/@vmukti.com Google-login emails?** (the join key)
2. **Who can review/merge PRs on `arcis-tms-backend`?** (gates Phase 2)
3. **Credit for a completed task → assignee(s) or whoever marked it Done?** (recommend assignees)
4. **Weekly digest email — do you want it, and via which provider?** (or defer)
5. **Department granularity** — use TMS departments as-is for Team-vs-Team?

## Recommended build order
1. **Phase 1 now** (seasons, rising star, achievements) — pure leaderboard, no external dependency, immediate engagement lift.
2. In parallel: get TMS API key + verify email alignment → enable **Team-vs-Team**.
3. **TMS endpoint PR** (§5) → once merged, **Phase 2** (quests, weighted scoring, goal meter) — the growth-steering core.
4. **Phase 3** (rewards, adoption view, onboarding; digest reusing TMS's email system).

---

## UPDATE 2026-07-21 — decisions confirmed + new feature

All §10 blockers resolved by Hardik:
1. **TMS emails MATCH** the @adiance.com/@vmukti.com Google-login emails → clean email join, **no alias map needed**.
2. **PR reviewer/merger on `arcis-tms-backend`: purvesh@adiance.com.**
3. Task credit → **assignees** (split evenly if multiple). [see §5.4]
4. **Weekly digest: YES**, and reuse **TMS's existing email system/infrastructure** (no new email provider to add).
5. **Department granularity: use TMS departments as-is** for Team-vs-Team.

### NEW Phase 2 feature — TMS Hygiene & Freshness (drive TMS adoption)
Goal (Hardik): some departments/individuals are lax about updating TMS — the leaderboard should *inspire them to keep TMS current*. Add a scored hygiene dimension that rewards staying up-to-date and gently nudges laggards:
- **Signals** (per user + per department, from the extended §5.1 endpoint): `updatedCount` (task updates in range), `onTimeCompletions`, `overdueCount`, `staleCount` (e.g. "Processing" with no update in N days).
- **Reward/score:** points for task updates + on-time completions; an **"On Top of It" hygiene badge**; overdue/stale feed a separate **hygiene rating** (kept distinct from raw points so we nudge without punishing high-volume workers).
- **Nudge surfaces:** personal card ("You have N overdue / M stale tasks — update them to climb"); the **adoption view** shows per-department TMS-adoption %, exposing lax teams.
- **Endpoint extension:** §5.1 `leaderboard-stats` also returns `updatedCount`, `overdueCount`, `staleCount`, `onTimeCompletions` per user for the range (all read-only aggregates over Task/TaskLog).

### §5.5 update: TMS PRs reviewed/merged by **purvesh@adiance.com**.
### §5 note: the digest email (Phase 3) will reuse TMS's existing email-sending mechanism rather than adding a provider.
