// Teams leaderboard: Claude-only team standings (TMS deferred to a later
// phase), computed entirely dashboard-side from data the collector already
// sends - payload.windows.*.members (per-window points/requests/tokens) and
// payload.playerDetail[userId].history (daily series, used for Hall of the
// Week). Rank history / season baseline / hall of fame are persisted via the
// same storage.js abstraction settings.js and hallOfFame.js already use.

import { getStorage } from './storage.js';
import { collectLeaderboardTeams } from './orgStructure.js';

const RANK_HISTORY_KEY = 'team-last-ranking.json';
const SEASON_BASELINE_KEY = 'team-season-baseline.json';
const TEAM_HOF_KEY = 'team-hall-of-fame.json';

const storage = getStorage();

let rankHistory = {}; // { [windowKey]: { [teamId]: rank } }
let seasonBaseline = {}; // { [seasonId]: { [teamId]: { rank, score } } }
let teamHallOfFame = []; // [{ seasonId, label, teamName, teamId, score, recordedAt }]

/** Load persisted team state from storage at boot. */
export async function loadTeamsState() {
  try {
    rankHistory = (await storage.getJSON(RANK_HISTORY_KEY)) || {};
  } catch (err) {
    console.warn(`[teams] failed to load rank history: ${err.message}`);
    rankHistory = {};
  }
  try {
    seasonBaseline = (await storage.getJSON(SEASON_BASELINE_KEY)) || {};
  } catch (err) {
    console.warn(`[teams] failed to load season baseline: ${err.message}`);
    seasonBaseline = {};
  }
  try {
    const stored = await storage.getJSON(TEAM_HOF_KEY);
    teamHallOfFame = Array.isArray(stored) ? stored : [];
  } catch (err) {
    console.warn(`[teams] failed to load team hall of fame: ${err.message}`);
    teamHallOfFame = [];
  }
}

/**
 * Sums each isTeam node's members' already-computed points/requests/tokens
 * for one window's (already-filtered) member list. Members mapped in the
 * org chart but absent from this window (no activity in it) contribute 0,
 * same "missing = zero, not fabricated" convention used everywhere else.
 * Returns teams ranked by score desc (ties: requests desc, then name).
 */
export function computeTeamStandings(windowMembers, teams) {
  const byEmail = new Map((windowMembers || []).map((m) => [String(m.email || '').toLowerCase(), m]));

  const standings = (teams || []).map((team) => {
    let score = 0;
    let requests = 0;
    let tokens = 0;
    let activeMembers = 0;
    let mostActiveMember = null;
    const members = [];

    for (const email of team.emails) {
      const m = byEmail.get(email);
      if (!m) continue;
      const points = typeof m.points === 'number' ? m.points : 0;
      score += points;
      requests += typeof m.requests === 'number' ? m.requests : 0;
      tokens += typeof m.tokens === 'number' ? m.tokens : 0;
      if (points > 0) activeMembers += 1;
      if (!mostActiveMember || points > mostActiveMember.points) {
        mostActiveMember = { userId: m.userId, name: m.name, initials: m.initials, points };
      }
      members.push({
        userId: m.userId,
        name: m.name,
        initials: m.initials,
        email: m.email,
        points,
        requests: m.requests ?? 0,
        tokens: m.tokens ?? 0,
        tier: m.tier ?? null,
      });
    }

    members.sort((a, b) => b.points - a.points);

    let tl = null;
    if (team.tlEmail) {
      const tlMember = byEmail.get(team.tlEmail);
      tl = { userId: tlMember ? tlMember.userId : null, name: tlMember ? tlMember.name : null, email: team.tlEmail };
    }

    return {
      id: team.id,
      name: team.name,
      org: team.org,
      tl,
      score,
      requests,
      tokens,
      activeMembers,
      totalMembers: team.emails.length,
      mostActiveMember,
      members,
    };
  });

  standings.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.requests !== a.requests) return b.requests - a.requests;
    return a.name.localeCompare(b.name);
  });

  return standings.map((t, i) => ({ ...t, rank: i + 1 }));
}

/** Rank this team had the last time updateTeamRankHistory() ran for this window, or null (first time seen). */
export function getPrevTeamRank(windowKey, teamId) {
  return rankHistory[windowKey] && typeof rankHistory[windowKey][teamId] === 'number'
    ? rankHistory[windowKey][teamId]
    : null;
}

/** Persists this cycle's ranks for one window, for next cycle's getPrevTeamRank() calls. */
export async function updateTeamRankHistory(windowKey, standings) {
  rankHistory = { ...rankHistory, [windowKey]: Object.fromEntries(standings.map((t) => [t.id, t.rank])) };
  await storage.putJSON(RANK_HISTORY_KEY, rankHistory);
}

function findBestRankGain(standings, baselineForSeason) {
  let best = null; // { rankGain, scoreGain, team }
  for (const t of standings) {
    if (t.score <= 0) continue;
    const base = baselineForSeason[t.id];
    if (!base) continue;
    const rankGain = base.rank - t.rank;
    const scoreGain = t.score - base.score;
    if (!best || rankGain > best.rankGain || (rankGain === best.rankGain && scoreGain > best.scoreGain)) {
      best = { rankGain, scoreGain, team: t };
    }
  }
  if (!best || best.rankGain <= 0) return null;

  const base = baselineForSeason[best.team.id];
  return {
    id: best.team.id,
    name: best.team.name,
    fromRank: base.rank,
    toRank: best.team.rank,
    rankGain: best.rankGain,
    score: best.team.score,
  };
}

/**
 * Mirrors the collector's compute_rising_star(), for teams: snapshots a
 * baseline on the first cycle of a new season (nothing to compare against
 * yet, returns null that cycle), then finds the team with the biggest
 * positive rank gain vs. that baseline on every later cycle. Only the
 * current season's baseline is kept (prior seasons have no further use).
 * Called once per ingest cycle (this is the one that persists the baseline).
 */
export async function updateSeasonBaselineAndGetRisingTeam(seasonStandings, seasonId) {
  let baselineForSeason = seasonBaseline[seasonId];

  if (!baselineForSeason) {
    baselineForSeason = Object.fromEntries(seasonStandings.map((t) => [t.id, { rank: t.rank, score: t.score }]));
    seasonBaseline = { [seasonId]: baselineForSeason };
    await storage.putJSON(SEASON_BASELINE_KEY, seasonBaseline);
    return null;
  }

  seasonBaseline = { [seasonId]: baselineForSeason };
  await storage.putJSON(SEASON_BASELINE_KEY, seasonBaseline);
  return findBestRankGain(seasonStandings, baselineForSeason);
}

/**
 * Read-only twin of the above, against whatever baseline is already
 * persisted - for serving GET /api/teams on demand between ingest cycles,
 * without re-snapshotting or re-writing anything.
 */
export function getRisingTeam(seasonStandings, seasonId) {
  const baselineForSeason = seasonBaseline[seasonId];
  if (!baselineForSeason) return null;
  return findBestRankGain(seasonStandings, baselineForSeason);
}

/** Every date string ("YYYY-MM-DD"), Monday through Sunday, for an ISO week. */
function isoWeekDateStrings(isoYear, isoWeek) {
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const jan4Day = jan4.getUTCDay() || 7; // 1=Mon..7=Sun
  const week1Monday = new Date(jan4);
  week1Monday.setUTCDate(jan4.getUTCDate() - (jan4Day - 1));
  const monday = new Date(week1Monday);
  monday.setUTCDate(week1Monday.getUTCDate() + (isoWeek - 1) * 7);

  const dates = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday);
    d.setUTCDate(monday.getUTCDate() + i);
    dates.push(d.toISOString().slice(0, 10));
  }
  return dates;
}

export function getTeamHallOfFame() {
  return teamHallOfFame;
}

/**
 * When an ingested payload carries `justEndedSeason` (the same trigger
 * appendChampionIfNew already uses for the player Hall of Fame), recomputes
 * which team scored the most for the exact week that just ended, straight
 * from each member's playerDetail.history (already-collected daily series -
 * no collector change needed), and persists it, deduped by seasonId.
 * `allMembers` (any window with full email/userId coverage - `all` is used
 * by the caller) resolves org-chart emails to the userId keys playerDetail
 * is stored under. Returns true if a new entry was recorded.
 */
export async function recordTeamOfTheWeekIfNew(justEndedSeason, allMembers, playerDetail) {
  if (!justEndedSeason || typeof justEndedSeason !== 'object') return false;
  const seasonId = justEndedSeason.id;
  if (!seasonId || teamHallOfFame.some((e) => e.seasonId === seasonId)) return false;

  const match = /^(\d{4})-W(\d{2})$/.exec(seasonId);
  if (!match) return false;
  const dateStrs = new Set(isoWeekDateStrings(Number(match[1]), Number(match[2])));

  const emailToUserId = new Map((allMembers || []).map((m) => [String(m.email || '').toLowerCase(), m.userId]));
  const detail = playerDetail || {};

  const scored = collectLeaderboardTeams().map((team) => {
    let score = 0;
    for (const email of team.emails) {
      const userId = emailToUserId.get(email);
      const history = userId && detail[userId] && detail[userId].history;
      if (!Array.isArray(history)) continue;
      for (const day of history) {
        if (dateStrs.has(day.date)) score += day.points || 0;
      }
    }
    return { id: team.id, name: team.name, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const winner = scored[0];
  if (!winner || winner.score <= 0) return false; // no real activity that week - nothing to crown

  teamHallOfFame = [
    ...teamHallOfFame,
    {
      seasonId,
      label: justEndedSeason.label || String(seasonId),
      teamName: winner.name,
      teamId: winner.id,
      score: winner.score,
      recordedAt: new Date().toISOString(),
    },
  ];
  await storage.putJSON(TEAM_HOF_KEY, teamHallOfFame);
  return true;
}
