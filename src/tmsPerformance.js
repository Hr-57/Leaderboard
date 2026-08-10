// TMS Performance Tracking - combines Claude usage (requests) with TMS task
// stats (completed/created) to categorize individuals and teams into a
// performance status, and tracks Improving/Stable/Declining trend against a
// season baseline. Computed entirely dashboard-side (mirrors src/teams.js's
// precedent of dashboard-side synthesis over collector-supplied raw data) -
// this is a new admin-only view, not part of the public windowed leaderboard.
//
// "Season" in this app is already one ISO week (see src/teams.js), so
// comparing against the season baseline doubles as a natural week-over-week
// trend - no separate cadence/snapshot mechanism needed.

import { getStorage } from './storage.js';

const INDIVIDUAL_BASELINE_KEY = 'tms-performance-baseline.json';
const TEAM_BASELINE_KEY = 'tms-team-performance-baseline.json';

// Same split used by the collector's existing quadrant achievement tag
// (ACHIEVEMENT_TAG_CONFIG.quadrant_high_percentile) - top/bottom 40%.
const HIGH_PERCENTILE = 0.4;
// Minimum composite-index movement (in percentile points, 0-100 scale) to
// call it Improving/Declining rather than Stable - filters out noise from
// small week-to-week fluctuations.
const TREND_NOISE_THRESHOLD = 8;

const storage = getStorage();

let individualBaseline = {}; // { [seasonId]: { [email]: index } }
let teamBaseline = {}; // { [seasonId]: { [teamId]: index } }

/** Load persisted TMS performance baselines from storage at boot. */
export async function loadTmsPerformanceState() {
  try {
    individualBaseline = (await storage.getJSON(INDIVIDUAL_BASELINE_KEY)) || {};
  } catch (err) {
    console.warn(`[tmsPerformance] failed to load individual baseline: ${err.message}`);
    individualBaseline = {};
  }
  try {
    teamBaseline = (await storage.getJSON(TEAM_BASELINE_KEY)) || {};
  } catch (err) {
    console.warn(`[tmsPerformance] failed to load team baseline: ${err.message}`);
    teamBaseline = {};
  }
}

/** Fractional rank (0 = best) of value's first occurrence in a desc-sorted list. JS port of the collector's _percentile_rank(). */
function percentileRank(value, sortedValuesDesc) {
  const n = sortedValuesDesc.length;
  if (n === 0) return 1;
  return sortedValuesDesc.indexOf(value) / n;
}

const CATEGORY = {
  EXCELLENT: { id: 'excellent', label: 'Excellent Performer', emoji: '\u{1F7E2}' },
  NEEDS_ATTENTION: { id: 'needs_attention', label: 'Needs Attention', emoji: '\u{1F7E0}' },
  EFFICIENT: { id: 'efficient_contributor', label: 'Efficient Contributor', emoji: '\u{1F535}' },
  NEEDS_SUPPORT: { id: 'needs_support', label: 'Needs Support', emoji: '\u{1F534}' },
  NOT_ENOUGH_DATA: { id: 'not_enough_data', label: 'Not Enough Data', emoji: '⚪' },
};

function categorize(highUsage, lowUsage, highCompletion, lowCompletion) {
  if (highUsage && highCompletion) return CATEGORY.EXCELLENT;
  if (highUsage && lowCompletion) return CATEGORY.NEEDS_ATTENTION;
  if (lowUsage && highCompletion) return CATEGORY.EFFICIENT;
  if (lowUsage && lowCompletion) return CATEGORY.NEEDS_SUPPORT;
  return null; // borderline (middle 20%) on one or both axes - no category forced
}

/**
 * Individual performance for every member with a TMS record. Members with no
 * TMS record (no department) or zero Claude requests get "Not Enough Data"
 * and are excluded from the percentile pools so their absence doesn't skew
 * everyone else's ranking. Input: the array /api/admin/members already
 * builds (has points/requests/tokens/tms{...}/department per member).
 */
export function computeIndividualPerformance(members) {
  const eligible = (members || []).filter(
    (m) => Array.isArray(m.department) && m.department.length > 0 && (m.requests || 0) > 0
  );

  const requestsDesc = eligible.map((m) => m.requests).sort((a, b) => b - a);
  const withCreated = eligible.filter((m) => (m.tms?.createdCount || 0) > 0);
  const completionRatesDesc = withCreated
    .map((m) => m.tms.completedCount / m.tms.createdCount)
    .sort((a, b) => b - a);

  return (members || []).map((m) => {
    const hasTmsRecord = Array.isArray(m.department) && m.department.length > 0;
    const requests = m.requests || 0;
    const tms = m.tms || {};
    const created = tms.createdCount || 0;
    const completionRate = created > 0 ? tms.completedCount / created : 0;

    if (!hasTmsRecord || requests <= 0) {
      return {
        email: m.email,
        name: m.name,
        requests,
        points: m.points || 0,
        tokens: m.tokens || 0,
        tms: { completedCount: tms.completedCount || 0, createdCount: created, updatedCount: tms.updatedCount || 0, onTimeCompletions: tms.onTimeCompletions || 0, overdueCount: tms.overdueCount || 0, staleCount: tms.staleCount || 0 },
        completionRate,
        category: CATEGORY.NOT_ENOUGH_DATA,
        index: null,
        trend: null,
      };
    }

    const usageRank = percentileRank(requests, requestsDesc);
    const highUsage = usageRank < HIGH_PERCENTILE;
    const lowUsage = usageRank > 1 - HIGH_PERCENTILE;

    let completionRank = 1;
    let highCompletion = false;
    let lowCompletion = false;
    if (created > 0) {
      completionRank = percentileRank(completionRate, completionRatesDesc);
      highCompletion = completionRank < HIGH_PERCENTILE;
      lowCompletion = completionRank > 1 - HIGH_PERCENTILE;
    }

    const category = categorize(highUsage, lowUsage, highCompletion, lowCompletion) || CATEGORY.NOT_ENOUGH_DATA;
    // Composite index (0-100, higher = better): average of both axes'
    // percentile scores, inverted so higher percentile-rank (0=best) becomes
    // a higher index. Used only for baseline/trend comparison, not shown directly.
    const index = Math.round(((1 - usageRank) + (1 - completionRank)) * 50);

    return {
      email: m.email,
      name: m.name,
      requests,
      points: m.points || 0,
      tokens: m.tokens || 0,
      tms: { completedCount: tms.completedCount || 0, createdCount: created, updatedCount: tms.updatedCount || 0, onTimeCompletions: tms.onTimeCompletions || 0, overdueCount: tms.overdueCount || 0, staleCount: tms.staleCount || 0 },
      completionRate,
      category,
      index,
      trend: null, // filled in by attachIndividualTrend()
    };
  });
}

/**
 * Team-level performance from computeTeamStandings()'s output - aggregates
 * each team's TMS totals across its members, derives team completion rate,
 * then percentile-ranks teams the same way as individuals.
 */
export function computeTeamPerformance(teamsWithMembers, membersByEmail) {
  const teamRows = (teamsWithMembers || []).map((team) => {
    let completed = 0;
    let created = 0;
    let updated = 0;
    let overdue = 0;
    let stale = 0;
    let hasAnyTmsRecord = false;

    for (const tm of team.members || []) {
      const full = membersByEmail.get(String(tm.email || '').toLowerCase());
      if (!full || !Array.isArray(full.department) || full.department.length === 0) continue;
      hasAnyTmsRecord = true;
      const tms = full.tms || {};
      completed += tms.completedCount || 0;
      created += tms.createdCount || 0;
      updated += tms.updatedCount || 0;
      overdue += tms.overdueCount || 0;
      stale += tms.staleCount || 0;
    }

    return {
      id: team.id,
      name: team.name,
      org: team.org,
      requests: team.requests,
      score: team.score,
      hasAnyTmsRecord,
      requestsActive: team.requests > 0,
      tms: { completedCount: completed, createdCount: created, updatedCount: updated, overdueCount: overdue, staleCount: stale },
      completionRate: created > 0 ? completed / created : 0,
    };
  });

  const eligible = teamRows.filter((t) => t.hasAnyTmsRecord && t.requestsActive);
  const requestsDesc = eligible.map((t) => t.requests).sort((a, b) => b - a);
  const withCreated = eligible.filter((t) => t.tms.createdCount > 0);
  const completionRatesDesc = withCreated.map((t) => t.completionRate).sort((a, b) => b - a);

  return teamRows.map((t) => {
    if (!t.hasAnyTmsRecord || !t.requestsActive) {
      return { ...t, category: CATEGORY.NOT_ENOUGH_DATA, index: null, trend: null };
    }

    const usageRank = percentileRank(t.requests, requestsDesc);
    const highUsage = usageRank < HIGH_PERCENTILE;
    const lowUsage = usageRank > 1 - HIGH_PERCENTILE;

    let completionRank = 1;
    let highCompletion = false;
    let lowCompletion = false;
    if (t.tms.createdCount > 0) {
      completionRank = percentileRank(t.completionRate, completionRatesDesc);
      highCompletion = completionRank < HIGH_PERCENTILE;
      lowCompletion = completionRank > 1 - HIGH_PERCENTILE;
    }

    const category = categorize(highUsage, lowUsage, highCompletion, lowCompletion) || CATEGORY.NOT_ENOUGH_DATA;
    const index = Math.round(((1 - usageRank) + (1 - completionRank)) * 50);

    return { ...t, category, index, trend: null };
  });
}

function trendFromDelta(delta) {
  if (delta == null) return { id: 'unknown', label: 'Not enough history yet' };
  if (delta > TREND_NOISE_THRESHOLD) return { id: 'improving', label: 'Improving' };
  if (delta < -TREND_NOISE_THRESHOLD) return { id: 'declining', label: 'Declining' };
  return { id: 'stable', label: 'Stable' };
}

/**
 * Snapshots this cycle's indexes as the season baseline on the first cycle
 * of a new season (returns everyone as "not enough history yet" that cycle),
 * then on every later cycle within the same season compares current index
 * to that baseline. Mirrors src/teams.js's updateSeasonBaselineAndGetRisingTeam.
 */
export async function updateIndividualBaselineAndAttachTrend(individuals, seasonId) {
  let baseline = individualBaseline[seasonId];
  const isFirstCycle = !baseline;
  if (isFirstCycle) {
    baseline = Object.fromEntries(
      individuals.filter((i) => i.index != null).map((i) => [String(i.email || '').toLowerCase(), i.index])
    );
    individualBaseline = { [seasonId]: baseline };
    await storage.putJSON(INDIVIDUAL_BASELINE_KEY, individualBaseline);
  } else {
    individualBaseline = { [seasonId]: baseline };
    await storage.putJSON(INDIVIDUAL_BASELINE_KEY, individualBaseline);
  }

  return individuals.map((i) => {
    if (i.index == null) return i;
    const baseIndex = baseline[String(i.email || '').toLowerCase()];
    const delta = isFirstCycle || baseIndex == null ? null : i.index - baseIndex;
    return { ...i, trend: trendFromDelta(delta) };
  });
}

/** Same as updateIndividualBaselineAndAttachTrend, for team rows. */
export async function updateTeamBaselineAndAttachTrend(teams, seasonId) {
  let baseline = teamBaseline[seasonId];
  const isFirstCycle = !baseline;
  if (isFirstCycle) {
    baseline = Object.fromEntries(teams.filter((t) => t.index != null).map((t) => [t.id, t.index]));
    teamBaseline = { [seasonId]: baseline };
    await storage.putJSON(TEAM_BASELINE_KEY, teamBaseline);
  } else {
    teamBaseline = { [seasonId]: baseline };
    await storage.putJSON(TEAM_BASELINE_KEY, teamBaseline);
  }

  return teams.map((t) => {
    if (t.index == null) return t;
    const baseIndex = baseline[t.id];
    const delta = isFirstCycle || baseIndex == null ? null : t.index - baseIndex;
    return { ...t, trend: trendFromDelta(delta) };
  });
}

/**
 * Read-only twin - for serving GET /api/admin/performance on demand between
 * ingest cycles, without re-snapshotting or re-writing anything.
 */
export function attachTrendReadOnly(rows, seasonId, baselineMap, idKey) {
  const baseline = baselineMap[seasonId];
  return rows.map((r) => {
    if (r.index == null) return r;
    const key = idKey === 'email' ? String(r.email || '').toLowerCase() : r.id;
    const baseIndex = baseline ? baseline[key] : undefined;
    const delta = !baseline || baseIndex == null ? null : r.index - baseIndex;
    return { ...r, trend: trendFromDelta(delta) };
  });
}

export function getIndividualBaseline() {
  return individualBaseline;
}

export function getTeamBaseline() {
  return teamBaseline;
}
