// Adiance x VMukti Claude Arena - leaderboard renderer.
//
// This app does NOT compute leaderboard math. An external local job POSTs a
// ready-to-render JSON payload to /api/ingest every ~15 minutes; this app
// authenticates that pusher, stores the latest payload (memory + disk), and
// authenticates + serves it to viewers signed in with an @adiance.com or
// @vmukti.com Google account.

import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import compression from 'compression';
import cookieSession from 'cookie-session';
import rateLimit from 'express-rate-limit';

import { loadFromDisk, getPayload, setPayload } from './src/store.js';
import { loadSettings, getSettings, saveSettings, validateSettings, normalizeQuestsForSave } from './src/settings.js';
import { loadHallOfFame, getHallOfFame, appendChampionIfNew } from './src/hallOfFame.js';
import { createGoogleClient, buildAuthUrl, exchangeCodeForTokens, verifyIdToken } from './src/googleAuth.js';
import { requireAuth } from './src/requireAuth.js';
import { requireAdmin, isAdminEmail } from './src/requireAdmin.js';
import { requireIngestSecret, hasValidBearer } from './src/ingestAuth.js';
import { isMappedEmail, collectLeaderboardTeams } from './src/orgStructure.js';
import {
  loadTeamsState,
  computeTeamStandings,
  getPrevTeamRank,
  updateTeamRankHistory,
  updateSeasonBaselineAndGetRisingTeam,
  getRisingTeam,
  recordTeamOfTheWeekIfNew,
  getTeamHallOfFame,
} from './src/teams.js';
import {
  loadTmsPerformanceState,
  computeIndividualPerformance,
  computeTeamPerformance,
  updateIndividualBaselineAndAttachTrend,
  updateTeamBaselineAndAttachTrend,
  attachTrendReadOnly,
  getIndividualBaseline,
  getTeamBaseline,
} from './src/tmsPerformance.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');

const {
  PORT = 8080,
  INGEST_SECRET,
  SESSION_SECRET,
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  OAUTH_REDIRECT_URL = 'https://leaderboard.adiancevmukti.com/auth/callback',
  ALLOWED_DOMAINS = 'adiance.com,vmukti.com',
  PUBLIC_BASE_URL = 'https://leaderboard.adiancevmukti.com',
  NODE_ENV = 'development',
  ADMIN_EMAILS = '',
} = process.env;

if (!INGEST_SECRET) {
  console.warn('[boot] INGEST_SECRET is not set - /api/ingest will reject every request until it is configured');
}
if (!SESSION_SECRET) {
  console.warn('[boot] SESSION_SECRET is not set - falling back to an insecure dev default. Set it before deploying.');
}
if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
  console.warn('[boot] GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not set - Google sign-in will fail until configured');
}
if (!ADMIN_EMAILS.trim()) {
  console.warn('[boot] ADMIN_EMAILS is not set - the admin panel will be inaccessible to everyone until it is configured');
}

const allowedDomains = ALLOWED_DOMAINS.split(',')
  .map((d) => d.trim().toLowerCase())
  .filter(Boolean);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // behind DigitalOcean's proxy

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        // Inline `style="..."` attributes (skeleton loaders) and JS-driven
        // element.style.* writes (avatar colors, progress bar width, tier
        // chip colors) need this. Scripts remain strictly external/'self'.
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'", 'https://accounts.google.com'],
      },
    },
    crossOriginEmbedderPolicy: false,
  })
);
app.use(compression());
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true })); // needed for the /dev-login form POST

app.use(
  cookieSession({
    name: 'sess',
    secret: SESSION_SECRET || 'dev-insecure-secret-change-me',
    maxAge: 30 * 24 * 60 * 60 * 1000,
    httpOnly: true,
    secure: NODE_ENV === 'production',
    sameSite: 'lax',
  })
);

// ---------------------------------------------------------------------------
// Health check - public, no auth, no session. This is what DO's platform pings.
// ---------------------------------------------------------------------------
app.get('/healthz', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

// ---------------------------------------------------------------------------
// Ingest - authenticated by shared secret, NOT by Google session.
// ---------------------------------------------------------------------------
const ingestLimiter = rateLimit({
  windowMs: 60_000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
});

app.post('/api/ingest', ingestLimiter, requireIngestSecret(INGEST_SECRET), async (req, res) => {
  const body = req.body;
  const looksLikeAPayload =
    body && typeof body === 'object' && typeof body.windows === 'object' && body.windows !== null && !Array.isArray(body.windows);

  if (!looksLikeAPayload) {
    return res.status(400).json({ error: 'invalid payload: a "windows" object is required' });
  }

  await setPayload(body);

  // Season Hall of Fame - the collector marks the payload that closes out a
  // season with `justEndedSeason`. Record its champion durably; dedupe by
  // seasonId so a retried/duplicate push for the same ended season never
  // double-adds it.
  if (body.justEndedSeason) {
    try {
      await appendChampionIfNew(body.justEndedSeason);
    } catch (err) {
      console.error(`[ingest] failed to record hall-of-fame entry: ${err.message}`);
    }
  }

  // Teams leaderboard (Claude-only, TMS deferred) - refresh rank history for
  // every window this cycle (so /api/teams always has a prevRank to compare
  // against, whichever window a viewer later requests), update the season
  // rising-team baseline, and record Team of the Week on a season rollover.
  // Best-effort: never fail the ingest over this.
  try {
    const settings = getSettings();
    const leaderboardTeams = collectLeaderboardTeams();
    const windows = body.windows;

    for (const windowKey of Object.keys(windows)) {
      const win = applySettingsToWindow(windows[windowKey], settings);
      const members = Array.isArray(win?.members) ? win.members : [];
      const standings = computeTeamStandings(members, leaderboardTeams);
      await updateTeamRankHistory(windowKey, standings);

      if (windowKey === 'season' && body.season && body.season.id) {
        await updateSeasonBaselineAndGetRisingTeam(standings, body.season.id);
      }
    }

    if (body.justEndedSeason) {
      const allWin = applySettingsToWindow(windows.all, settings);
      const allMembers = Array.isArray(allWin?.members) ? allWin.members : [];
      await recordTeamOfTheWeekIfNew(body.justEndedSeason, allMembers, body.playerDetail);
    }
  } catch (err) {
    console.error(`[ingest] failed to update team standings: ${err.message}`);
  }

  // TMS Performance Tracking - snapshot this cycle's individual/team
  // performance index as the season baseline so /api/admin/performance can
  // report an Improving/Stable/Declining trend. Deliberately built from the
  // SEASON window's members (this week's own activity), not all-time totals
  // - an all-time cumulative index barely moves week to week, which would
  // make "trend" meaningless. This mirrors the Rising Team baseline above,
  // which also snapshots season-window standings specifically. Best-effort:
  // never fail the ingest over this.
  try {
    if (body.season && body.season.id) {
      const settings = getSettings();
      const seasonWin = applySettingsToWindow(body.windows.season, settings);
      const seasonMembers = Array.isArray(seasonWin?.members) ? seasonWin.members : [];

      const individuals = computeIndividualPerformance(seasonMembers);
      await updateIndividualBaselineAndAttachTrend(individuals, body.season.id);

      const leaderboardTeams = teamsIncludingUnassigned(seasonMembers, collectLeaderboardTeams());
      const standings = computeTeamStandings(seasonMembers, leaderboardTeams);
      const membersByEmail = new Map(seasonMembers.map((m) => [String(m.email || '').toLowerCase(), m]));
      const teamPerf = computeTeamPerformance(standings, membersByEmail);
      await updateTeamBaselineAndAttachTrend(teamPerf, body.season.id);
    }
  } catch (err) {
    console.error(`[ingest] failed to update TMS performance baseline: ${err.message}`);
  }

  return res.json({ ok: true, receivedWindows: Object.keys(body.windows) });
});

// ---------------------------------------------------------------------------
// Settings - fetched by the collector (bearer secret) OR an admin session.
// ---------------------------------------------------------------------------
app.get('/api/settings', (req, res) => {
  const validIngest = hasValidBearer(req, INGEST_SECRET);
  const validAdmin = Boolean(req.session && req.session.user && isAdminEmail(req.session.user.email, ADMIN_EMAILS));
  if (!validIngest && !validAdmin) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  return res.json(getSettings());
});

// ---------------------------------------------------------------------------
// Render-time application of admin settings - an instant-feedback safety
// net. The collector also applies these settings upstream on its own
// ~15-minute cycle; this just means an admin edit shows up on refresh
// immediately instead of waiting for the next collector push.
// ---------------------------------------------------------------------------
function computeInitials(name) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return '?';
  const parts = trimmed.split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function applySettingsToWindow(win, settings) {
  if (!win) return win;

  let members = Array.isArray(win.members) ? win.members.slice() : [];

  const excluded = new Set((settings.excludedEmails || []).map((e) => String(e).toLowerCase()));
  members = members.filter((m) => !excluded.has(String(m.email || '').toLowerCase()));

  const overrides = settings.displayNameOverrides || {};
  const overrideKeysLower = new Map(Object.keys(overrides).map((k) => [k.toLowerCase(), k]));
  members = members.map((m) => {
    const overrideKey = overrideKeysLower.get(String(m.email || '').toLowerCase());
    if (overrideKey === undefined) return m;
    const newName = overrides[overrideKey];
    return { ...m, name: newName, initials: computeInitials(newName) };
  });

  // Re-rank contiguously after filtering. Movement (delta/prevRank) is left
  // exactly as the payload already had it - we're not recomputing history,
  // just presenting fewer rows.
  members.sort((a, b) => (b.points ?? 0) - (a.points ?? 0));
  members = members.map((m, i) => ({ ...m, rank: i + 1 }));

  if (!settings.showSpend) {
    members = members.map((m) => {
      if (!Object.prototype.hasOwnProperty.call(m, 'netSpend')) return m;
      const { netSpend, ...rest } = m;
      return rest;
    });
  }

  return { ...win, members };
}

// ---------------------------------------------------------------------------
// Viewer API - requires a signed-in session.
// ---------------------------------------------------------------------------
app.get('/api/board', requireAuth, (req, res) => {
  const payload = getPayload();
  if (!payload) {
    return res.json({ warmingUp: true });
  }

  const settings = getSettings();
  const windows = payload.windows && typeof payload.windows === 'object' ? payload.windows : {};
  const availableWindows = Object.keys(windows);

  let key = typeof req.query.window === 'string' ? req.query.window : null;
  if (!key || !windows[key]) {
    key = windows['7d'] ? '7d' : availableWindows[0] || null;
  }
  const win = applySettingsToWindow(key ? windows[key] : null, settings);

  // Season / champion / rising star / hall-of-fame meta - exposed on every
  // window response (not just window=season) so the champion banner, rising
  // star spotlight, and hall-of-fame section can render regardless of which
  // tab the viewer currently has open. All optional: older payloads that
  // predate these fields simply omit them and the frontend renders nothing
  // for that piece.
  const seasonWindow = windows.season ? applySettingsToWindow(windows.season, settings) : null;
  const seasonMembers = seasonWindow && Array.isArray(seasonWindow.members) ? seasonWindow.members : [];
  const champion = seasonMembers.find((m) => m.rank === 1) || null;

  // risingStar (unlike champion/members) carries no email - only userId - so
  // it can't be filtered by excludedEmails directly. Cross-check it against
  // the already-filtered season member list instead: if its userId isn't in
  // there, the member behind it was hidden (or excluded some other way), so
  // don't surface the spotlight for them.
  const rawRisingStar = payload.risingStar ?? null;
  const risingStar =
    rawRisingStar && seasonMembers.some((m) => m.userId === rawRisingStar.userId) ? rawRisingStar : null;

  const excludedEmailsLower = new Set((settings.excludedEmails || []).map((e) => String(e).toLowerCase()));
  const hallOfFame = [...getHallOfFame()]
    .reverse()
    .filter((entry) => !excludedEmailsLower.has(String(entry.championEmail || '').toLowerCase()));

  res.json({
    window: key,
    availableWindows,
    generatedAt: payload.generatedAt ?? null,
    dataThroughAt: payload.dataThroughAt ?? null,
    collectionStartedAt: payload.collectionStartedAt ?? null,
    coverage: win?.coverage ?? null,
    windowSeconds: win?.windowSeconds ?? null,
    members: Array.isArray(win?.members) ? win.members : [],
    boardTitle: settings.boardTitle,
    season: payload.season ?? null,
    champion,
    risingStar,
    // Newest-first for display, per the hall-of-fame spec.
    hallOfFame,
    // Team-vs-team standings live on GET /api/teams now (real org hierarchy,
    // Claude-only scoring - see src/teams.js). TMS hygiene indicators below
    // are unrelated to that and stay here.
    tmsAvailable: payload.tmsAvailable ?? null,
    tmsThrough: payload.tmsThrough ?? null,
    // Phase 2B - Quests + Company Goal. The collector computes `progress`
    // (per-quest) and `current`/`pct` (goal) from the live payload on its
    // own cycle and pushes them here; this endpoint just passes them
    // through unmodified. Both optional: older payloads that predate these
    // fields simply omit them and the frontend renders nothing for them.
    quests: Array.isArray(payload.quests) ? payload.quests : [],
    goal: payload.goal ?? null,
  });
});

// ---------------------------------------------------------------------------
// Teams - real Adiance/VMukti org hierarchy (see src/orgStructure.js),
// Claude-only scoring (TMS deferred to a later phase - see src/teams.js).
// Available to every signed-in viewer, same as /api/board - there's nothing
// admin-only here.
// ---------------------------------------------------------------------------
app.get('/api/teams', requireAuth, (req, res) => {
  const payload = getPayload();
  if (!payload) {
    return res.json({ warmingUp: true });
  }

  const settings = getSettings();
  const windows = payload.windows && typeof payload.windows === 'object' ? payload.windows : {};
  const availableWindows = Object.keys(windows);

  let key = typeof req.query.window === 'string' ? req.query.window : null;
  if (!key || !windows[key]) {
    key = windows['7d'] ? '7d' : availableWindows[0] || null;
  }

  const leaderboardTeams = collectLeaderboardTeams();
  const win = key ? applySettingsToWindow(windows[key], settings) : null;
  const members = Array.isArray(win?.members) ? win.members : [];
  const standings = computeTeamStandings(members, leaderboardTeams).map((t) => {
    const prevRank = getPrevTeamRank(key, t.id);
    return { ...t, prevRank, delta: prevRank != null ? prevRank - t.rank : null };
  });

  // championTeam/risingTeam always reflect the season window specifically
  // (this week's competition), regardless of which window the viewer is
  // looking at - same convention /api/board already uses for champion/risingStar.
  let championTeam = null;
  let risingTeam = null;
  if (windows.season && payload.season && payload.season.id) {
    const seasonWin = applySettingsToWindow(windows.season, settings);
    const seasonMembers = Array.isArray(seasonWin?.members) ? seasonWin.members : [];
    const seasonStandings = computeTeamStandings(seasonMembers, leaderboardTeams);
    championTeam = seasonStandings.find((t) => t.rank === 1 && t.score > 0) || null;
    risingTeam = getRisingTeam(seasonStandings, payload.season.id);
  }

  res.json({
    window: key,
    availableWindows,
    teams: standings,
    championTeam,
    risingTeam,
    // Newest-first for display, same convention as the player Hall of Fame.
    hallOfWeek: [...getTeamHallOfFame()].reverse(),
  });
});

// ---------------------------------------------------------------------------
// Player profile - lifetime totals, achievement tags, product breakdown, and
// daily history for one player. Any signed-in board viewer can open anyone's
// profile (it's the same public performance info already visible in
// aggregate on the board) - this is read-only, there's nothing here an admin
// session can do that a regular session can't.
// ---------------------------------------------------------------------------
app.get('/api/player/:userId', requireAuth, (req, res) => {
  const payload = getPayload();
  if (!payload) {
    return res.json({ warmingUp: true });
  }

  const settings = getSettings();
  const windows = payload.windows && typeof payload.windows === 'object' ? payload.windows : {};
  const { userId } = req.params;

  // The `all` window is the source of truth for existence + lifetime totals
  // (requests/tokens/products/streak/badges/nextMilestone) - same filtering
  // (excluded emails, display-name overrides, showSpend) as every other view.
  const allWindow = windows.all ? applySettingsToWindow(windows.all, settings) : null;
  const allMembers = allWindow && Array.isArray(allWindow.members) ? allWindow.members : [];
  const member = allMembers.find((m) => m.userId === userId);
  if (!member) {
    return res.status(404).json({ error: 'not found' });
  }

  // Current-window snapshot (rank/tier/movement) - whichever window the
  // viewer had open on the board, same fallback as /api/board.
  const availableWindows = Object.keys(windows);
  let windowKey = typeof req.query.window === 'string' ? req.query.window : null;
  if (!windowKey || !windows[windowKey]) {
    windowKey = windows['7d'] ? '7d' : availableWindows[0] || null;
  }
  const win = windowKey ? applySettingsToWindow(windows[windowKey], settings) : null;
  const winMembers = win && Array.isArray(win.members) ? win.members : [];
  const winMember = winMembers.find((m) => m.userId === userId) || null;

  // History + product breakdown come from the collector's playerDetail field
  // (optional - older payloads that predate it simply have nothing here).
  const detail = (payload.playerDetail && payload.playerDetail[userId]) || {};

  res.json({
    userId: member.userId,
    email: member.email,
    name: member.name,
    initials: member.initials,
    requests: member.requests,
    tokens: member.tokens,
    ...(Object.prototype.hasOwnProperty.call(member, 'netSpend') ? { netSpend: member.netSpend } : {}),
    streakDays: member.streakDays,
    badges: Array.isArray(member.badges) ? member.badges : [],
    nextMilestone: member.nextMilestone || null,
    window: windowKey,
    rank: winMember ? winMember.rank : null,
    tier: winMember ? winMember.tier : null,
    prevRank: winMember ? winMember.prevRank : null,
    delta: winMember ? winMember.delta : null,
    points: winMember ? winMember.points : null,
    history: Array.isArray(detail.history) ? detail.history : [],
    products: detail.products || {},
  });
});

app.get('/api/me', requireAuth, (req, res) => {
  const { email, name } = req.session.user;
  res.json({ email, name, isAdmin: isAdminEmail(email, ADMIN_EMAILS) });
});

// ---------------------------------------------------------------------------
// Admin API - requires a signed-in session on the ADMIN_EMAILS allowlist.
// ---------------------------------------------------------------------------
app.get('/api/admin/settings', requireAuth, requireAdmin(ADMIN_EMAILS), (req, res) => {
  res.json(getSettings());
});

app.post('/api/admin/settings', requireAuth, requireAdmin(ADMIN_EMAILS), async (req, res) => {
  const body = { ...(req.body || {}) };
  // Phase 2B - fill in a server-generated quest id BEFORE validating, so a
  // brand-new quest from the "Add Quest" form (which has no id yet) is
  // validated and saved the same way as an existing quest being edited.
  if (Array.isArray(body.quests)) {
    body.quests = normalizeQuestsForSave(body.quests);
  }

  const { errors } = validateSettings(body);
  if (errors.length) {
    return res.status(400).json({ error: 'invalid settings', details: errors });
  }
  try {
    const saved = await saveSettings(body, req.session.user.email);
    return res.json(saved);
  } catch (err) {
    console.error(`[admin/settings] failed to save: ${err.message}`);
    return res.status(500).json({ error: 'failed to save settings' });
  }
});

// ---------------------------------------------------------------------------
// Admin members - the FULL, unfiltered roster (unlike /api/board, which
// applies applySettingsToWindow and therefore drops excluded members). The
// admin panel needs to see hidden members too, or there would be no way to
// un-hide someone once they're excluded. Shared by /api/admin/members and
// /api/admin/performance (and the ingest-time TMS performance baseline hook)
// so all three see the exact same roster shape.
// ---------------------------------------------------------------------------
function buildAdminMemberRoster(payload, settings) {
  const excludedEmails = Array.isArray(settings.excludedEmails) ? settings.excludedEmails : [];
  const excluded = new Set(excludedEmails.map((e) => String(e).toLowerCase()));
  const overrides = settings.displayNameOverrides || {};
  const overrideKeysLower = new Map(Object.keys(overrides).map((k) => [k.toLowerCase(), k]));

  const windows = payload && payload.windows && typeof payload.windows === 'object' ? payload.windows : {};
  const allWindow = windows.all || null;
  const rawMembers = Array.isArray(allWindow?.members) ? allWindow.members.slice() : [];

  const seen = new Set();
  const members = rawMembers.map((m) => {
    const email = String(m.email || '');
    const emailLower = email.toLowerCase();
    seen.add(emailLower);
    const overrideKey = overrideKeysLower.get(emailLower);
    const displayNameOverride = overrideKey !== undefined ? overrides[overrideKey] : null;
    const name = displayNameOverride || m.name || email;
    return {
      email,
      name,
      initials: computeInitials(name),
      points: typeof m.points === 'number' ? m.points : 0,
      requests: typeof m.requests === 'number' ? m.requests : 0,
      tokens: typeof m.tokens === 'number' ? m.tokens : 0,
      netSpend: typeof m.netSpend === 'number' ? m.netSpend : null,
      achievementTags: Array.isArray(m.achievementTags) ? m.achievementTags : [],
      department: Array.isArray(m.department) ? m.department : [],
      tms: {
        completedCount: (m.tms && m.tms.completedCount) || 0,
        createdCount: (m.tms && m.tms.createdCount) || 0,
        updatedCount: (m.tms && m.tms.updatedCount) || 0,
        onTimeCompletions: (m.tms && m.tms.onTimeCompletions) || 0,
        overdueCount: (m.tms && m.tms.overdueCount) || 0,
        staleCount: (m.tms && m.tms.staleCount) || 0,
      },
      excluded: excluded.has(emailLower),
      displayNameOverride: displayNameOverride || null,
    };
  });

  // Any excluded email not present in the current roster (e.g. hidden and no
  // recent activity) still needs to be reachable so it can be un-hidden.
  for (const rawEmail of excludedEmails) {
    const emailLower = String(rawEmail).toLowerCase();
    if (seen.has(emailLower)) continue;
    seen.add(emailLower);
    const overrideKey = overrideKeysLower.get(emailLower);
    const displayNameOverride = overrideKey !== undefined ? overrides[overrideKey] : null;
    const name = displayNameOverride || rawEmail;
    members.push({
      email: rawEmail,
      name,
      initials: computeInitials(name),
      points: 0,
      excluded: true,
      displayNameOverride: displayNameOverride || null,
    });
  }

  members.sort((a, b) => {
    if (a.excluded !== b.excluded) return a.excluded ? 1 : -1;
    return (b.points ?? 0) - (a.points ?? 0);
  });

  // Unassigned Users - the same (non-hidden) members who aren't mapped to
  // any team in src/orgStructure.js. Anyone hidden via excludedEmails is
  // left out here too, same as everywhere else on the board. (The real org
  // hierarchy itself is served by the public Teams tab - GET /api/teams -
  // this admin panel no longer duplicates a Team Hierarchy tree.)
  const visibleMembers = members.filter((m) => !m.excluded);
  const unassigned = visibleMembers.filter((m) => !isMappedEmail(m.email));

  return { members, unassigned };
}

app.get('/api/admin/members', requireAuth, requireAdmin(ADMIN_EMAILS), (req, res) => {
  const payload = getPayload();
  const settings = getSettings();
  res.json(buildAdminMemberRoster(payload, settings));
});

// ---------------------------------------------------------------------------
// TMS Performance Tracking (admin-only) - combines Claude usage (requests)
// with TMS task stats to categorize individuals and teams into a performance
// status + trend. Always computed over the "all" window (same convention the
// TMS task-status tab already uses - TMS hygiene isn't a "did they use Claude
// in this window" concept). Read-only: reads whatever baseline the ingest-time
// hook (see /api/ingest) already snapshotted; never writes here.
// ---------------------------------------------------------------------------
// Appends a synthetic "Unassigned" team (id: 'unassigned') covering any
// window member not mapped to one of the 13 real leaderboard teams, so
// nobody's performance silently disappears once individuals are only ever
// shown nested under a team. Flows through the exact same computeTeamStandings
// / computeTeamPerformance pipeline as a real team - no special-casing needed
// downstream. Returns leaderboardTeams unchanged if everyone is mapped.
function teamsIncludingUnassigned(windowMembers, leaderboardTeams) {
  const mappedEmails = new Set(leaderboardTeams.flatMap((t) => t.emails));
  const unassignedEmails = (windowMembers || [])
    .map((m) => String(m.email || '').toLowerCase())
    .filter((e) => e && !mappedEmails.has(e));
  if (!unassignedEmails.length) return leaderboardTeams;
  return [...leaderboardTeams, { id: 'unassigned', name: 'Unassigned', org: null, tlEmail: null, emails: unassignedEmails }];
}

app.get('/api/admin/performance', requireAuth, requireAdmin(ADMIN_EMAILS), (req, res) => {
  const payload = getPayload();
  if (!payload) return res.json({ warmingUp: true });

  const settings = getSettings();
  const windows = payload.windows && typeof payload.windows === 'object' ? payload.windows : {};
  const availableWindows = Object.keys(windows);

  // Claude usage side (requests/score/tokens) follows the requested window,
  // same resolution rule as /api/teams. TMS task counts (created/completed/
  // overdue/stale) do NOT change with this - the TMS API only ever returns
  // one rolling 30-day snapshot per cycle (no daily breakdown exists
  // upstream), and the collector attaches that same snapshot identically to
  // every window's members - so those numbers look the same no matter which
  // window is selected here. That's a real data limitation, not a bug.
  let key = typeof req.query.window === 'string' ? req.query.window : null;
  if (!key || !windows[key]) {
    key = windows['7d'] ? '7d' : availableWindows[0] || null;
  }
  const win = key ? applySettingsToWindow(windows[key], settings) : null;
  const selectedByEmail = new Map(
    (Array.isArray(win?.members) ? win.members : []).map((m) => [String(m.email || '').toLowerCase(), m])
  );

  // Team ROSTERS are always built from the "all" window (everyone who has
  // ever used Claude, with their tms/department data - identical across
  // every window per the collector), then each member's requests/points/
  // tokens are overlaid from the selected window (0 if they had no activity
  // in it). Without this, a real team member with zero activity in a short
  // window (e.g. "Yesterday") would silently vanish from their team here -
  // exactly the DevOps/Vivek bug already fixed for the Task Status tab,
  // reintroduced by making this view window-aware. Excluded/hidden members
  // never reach here either way - applySettingsToWindow filters them out.
  const allWin = applySettingsToWindow(windows.all, settings);
  const allWindowMembers = Array.isArray(allWin?.members) ? allWin.members : [];
  const windowMembers = allWindowMembers.map((m) => {
    const sel = selectedByEmail.get(String(m.email || '').toLowerCase());
    return {
      ...m,
      requests: sel ? sel.requests : 0,
      points: sel ? sel.points : 0,
      tokens: sel ? sel.tokens : 0,
    };
  });

  const seasonId = payload.season && payload.season.id ? payload.season.id : null;

  let individuals = computeIndividualPerformance(windowMembers);
  if (seasonId) individuals = attachTrendReadOnly(individuals, seasonId, getIndividualBaseline(), 'email');
  const individualsByEmail = new Map(individuals.map((i) => [String(i.email || '').toLowerCase(), i]));

  const leaderboardTeams = teamsIncludingUnassigned(windowMembers, collectLeaderboardTeams());
  const standings = computeTeamStandings(windowMembers, leaderboardTeams);
  const membersByEmail = new Map(windowMembers.map((m) => [String(m.email || '').toLowerCase(), m]));
  let teams = computeTeamPerformance(standings, membersByEmail);
  if (seasonId) teams = attachTrendReadOnly(teams, seasonId, getTeamBaseline(), 'id');

  // Nest each team's own members' individual performance (already computed
  // above, in the same categories/trend as before) directly under that team,
  // in the same "needs support first" order used previously - individuals are
  // no longer shown as their own separate list.
  const standingsById = new Map(standings.map((t) => [t.id, t]));
  const CATEGORY_ORDER = { needs_support: 0, needs_attention: 1, efficient_contributor: 2, excellent: 3, not_enough_data: 4 };
  teams = teams.map((t) => {
    const roster = standingsById.get(t.id);
    const teamEmails = roster && Array.isArray(roster.members) ? roster.members.map((m) => String(m.email || '').toLowerCase()) : [];
    const members = teamEmails
      .map((e) => individualsByEmail.get(e))
      .filter(Boolean)
      .sort((a, b) => {
        const oa = CATEGORY_ORDER[a.category ? a.category.id : 'not_enough_data'];
        const ob = CATEGORY_ORDER[b.category ? b.category.id : 'not_enough_data'];
        if (oa !== ob) return oa - ob;
        return (b.requests || 0) - (a.requests || 0);
      });
    return { ...t, members };
  });

  res.json({
    window: key,
    availableWindows,
    teams,
    generatedAt: payload.generatedAt || null,
    tmsAvailable: payload.tmsAvailable ?? null,
    tmsThrough: payload.tmsThrough ?? null,
  });
});

// ---------------------------------------------------------------------------
// Google OAuth
// ---------------------------------------------------------------------------
const googleClient = createGoogleClient({
  clientId: GOOGLE_CLIENT_ID,
  clientSecret: GOOGLE_CLIENT_SECRET,
  redirectUri: OAUTH_REDIRECT_URL,
});

app.get('/auth/login', (req, res) => {
  const state = crypto.randomBytes(16).toString('hex');
  req.session.oauthState = state;
  const url = buildAuthUrl(googleClient, {
    state,
    // Only a useful UX hint when there's a single allowed domain - hd is
    // never trusted as an authorization decision on its own (see callback).
    hd: allowedDomains.length === 1 ? allowedDomains[0] : undefined,
  });
  res.redirect(url);
});

app.get('/auth/callback', async (req, res) => {
  try {
    const { code, state, error } = req.query;

    if (error) {
      return res.redirect(`/login?error=${encodeURIComponent(String(error))}`);
    }
    if (!code || !state || !req.session || state !== req.session.oauthState) {
      return res.status(400).send('Invalid or expired sign-in attempt. Please try again from /login.');
    }
    delete req.session.oauthState;

    const tokens = await exchangeCodeForTokens(googleClient, String(code));
    const idPayload = await verifyIdToken(googleClient, tokens.id_token, GOOGLE_CLIENT_ID);

    const email = String(idPayload.email || '').toLowerCase();
    const domain = email.split('@')[1] || '';
    const allowed = idPayload.email_verified === true && allowedDomains.includes(domain);

    if (!allowed) {
      return res.status(403).sendFile(path.join(PUBLIC_DIR, '403.html'));
    }

    req.session.user = {
      email,
      name: idPayload.name || email,
      picture: idPayload.picture || null,
    };
    return res.redirect('/');
  } catch (err) {
    console.error(`[auth/callback] sign-in failed: ${err.message}`);
    return res.status(500).send('Sign-in failed. Please try again.');
  }
});

// DEV ONLY — never enabled in .do/app.yaml. True whenever the dev-bypass
// login stand-in is active (see requireAuth.js for the matching check).
const devAuthBypassActive = process.env.DEV_AUTH_BYPASS === '1' && NODE_ENV !== 'production';

function logout(req, res) {
  req.session = null;
  res.redirect(devAuthBypassActive ? '/dev-login' : '/login');
}
app.get('/auth/logout', logout);
app.post('/auth/logout', logout);

// ---------------------------------------------------------------------------
// Dev-only "sign in as" picker — stands in for real Google login while
// DEV_AUTH_BYPASS is on, so both the admin and regular-user access paths can
// be exercised locally without a GCP OAuth client. Sets req.session.user
// through the exact same field requireAuth/requireAdmin already check, so
// nothing about the access-control logic itself changes once this is
// replaced by real Google OAuth later — only how the session gets populated.
// ---------------------------------------------------------------------------
if (devAuthBypassActive) {
  app.get('/dev-login', (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'dev-login.html'));
  });
  app.post('/dev-login', (req, res) => {
    const email = String((req.body && req.body.email) || '').toLowerCase().trim();
    const name = String((req.body && req.body.name) || '').trim();
    if (!email) {
      return res.status(400).send('email required');
    }
    req.session.user = { email, name: name || email };
    res.redirect('/');
  });
}

// ---------------------------------------------------------------------------
// SPA entry points + static assets
// ---------------------------------------------------------------------------
app.get('/', (req, res) => {
  if (req.session && req.session.user) {
    return res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  }
  if (devAuthBypassActive) {
    return res.redirect('/dev-login');
  }
  return res.sendFile(path.join(PUBLIC_DIR, 'login.html'));
});

app.get('/login', (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'login.html'));
});

app.get('/admin', requireAuth, (req, res) => {
  const email = req.session && req.session.user && req.session.user.email;
  if (!isAdminEmail(email, ADMIN_EMAILS)) {
    return res.status(403).sendFile(path.join(PUBLIC_DIR, 'admin-403.html'));
  }
  return res.sendFile(path.join(PUBLIC_DIR, 'admin.html'));
});

app.use(express.static(PUBLIC_DIR, { index: false }));

app.use((req, res) => {
  res.status(404).json({ error: 'not found' });
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function boot() {
  await loadFromDisk();
  await loadSettings();
  await loadHallOfFame();
  await loadTeamsState();
  await loadTmsPerformanceState();

  app.listen(PORT, () => {
    console.log(`[boot] leaderboard-dashboard listening on port ${PORT} (${NODE_ENV})`);
    console.log(`[boot] public base url: ${PUBLIC_BASE_URL}`);
    console.log(`[boot] allowed domains: ${allowedDomains.join(', ') || '(none configured)'}`);
  });
}

boot();

export default app;
