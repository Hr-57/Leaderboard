// Admin-editable board settings: persisted durably (see storage.js) as
// admin-settings.json, cached in memory, and applied both at render-time
// (server.js's /api/board, for instant feedback) and fetched by the external
// collector via GET /api/settings (so the *next* push already reflects them).

import crypto from 'node:crypto';

import { getStorage } from './storage.js';

const SETTINGS_KEY = 'admin-settings.json';

// Phase 2B - Quests + Company Goal. The collector reads these via
// GET /api/settings, computes progress against the live payload on its own
// ~15-minute cycle, and pushes the result back as top-level `quests`
// (config + a computed `progress` block) and `goal` (config + computed
// `current`/`pct`) on the ingest payload - see server.js's /api/board.
export const QUEST_METRICS = ['requests', 'tokens', 'activityPoints', 'tms_completed', 'tms_updates'];
export const QUEST_SCOPES = ['individual', 'team'];
export const QUEST_WINDOWS = ['season', '7d', '30d'];
export const GOAL_WINDOWS = ['season', '30d', 'all'];

export const DEFAULT_SETTINGS = {
  version: 1,
  updatedAt: null,
  updatedBy: null,
  boardTitle: 'Claude Arena',
  showSpend: false,
  excludedEmails: [],
  displayNameOverrides: {},
  seasonStartDate: null,
  scoring: {
    requestWeight: 10,
    // Kept high on purpose - see leaderboard_push.py's LEADERBOARD_CONFIG
    // comment. Requests are the primary, tool-neutral ranking signal;
    // tokens are a smaller secondary factor (still shown everywhere).
    tokensPerPoint: 200000,
    breadthBonusPerExtraProduct: 0.15,
  },
  tierPercentiles: [
    ['Legendary', 0.05],
    ['Diamond', 0.15],
    ['Platinum', 0.3],
    ['Gold', 0.5],
    ['Silver', 0.75],
    ['Bronze', 1.0],
  ],
  // Each: {id,title,description,metric,target,bonusPoints,scope,window,active}
  quests: [],
  goal: {
    enabled: false,
    label: '',
    metric: 'requests',
    target: 0,
    window: '30d',
  },
};

function cloneDefaults() {
  return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
}

const storage = getStorage();

let currentSettings = null;

/** Load persisted settings from storage at boot, falling back to defaults. */
export async function loadSettings() {
  try {
    const stored = await storage.getJSON(SETTINGS_KEY);
    currentSettings = stored ? { ...cloneDefaults(), ...stored } : cloneDefaults();
    console.log(stored ? '[settings] loaded existing admin settings from storage' : '[settings] no stored admin settings yet - using defaults');
  } catch (err) {
    console.warn(`[settings] failed to load: ${err.message}`);
    currentSettings = cloneDefaults();
  }
}

/** Returns the current settings, defaulting them in-memory if never loaded. */
export function getSettings() {
  if (!currentSettings) currentSettings = cloneDefaults();
  return currentSettings;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Validates a (partial) settings patch. Returns { errors: string[] } -
 * an empty array means the patch is acceptable to merge and persist.
 */
export function validateSettings(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { errors: ['settings body must be a JSON object'] };
  }

  if (input.boardTitle !== undefined && typeof input.boardTitle !== 'string') {
    errors.push('boardTitle must be a string');
  }

  if (input.showSpend !== undefined && typeof input.showSpend !== 'boolean') {
    errors.push('showSpend must be a boolean');
  }

  if (input.excludedEmails !== undefined) {
    if (!Array.isArray(input.excludedEmails)) {
      errors.push('excludedEmails must be an array of email strings');
    } else {
      for (const e of input.excludedEmails) {
        if (typeof e !== 'string' || !EMAIL_RE.test(e)) {
          errors.push(`excludedEmails: "${e}" does not look like an email`);
        }
      }
    }
  }

  if (input.displayNameOverrides !== undefined) {
    if (!isPlainObject(input.displayNameOverrides)) {
      errors.push('displayNameOverrides must be an object mapping email -> name');
    } else {
      for (const [email, name] of Object.entries(input.displayNameOverrides)) {
        if (!EMAIL_RE.test(email)) errors.push(`displayNameOverrides: "${email}" does not look like an email`);
        if (typeof name !== 'string' || !name.trim()) errors.push(`displayNameOverrides["${email}"] must be a non-empty string`);
      }
    }
  }

  if (input.seasonStartDate !== undefined && input.seasonStartDate !== null) {
    if (typeof input.seasonStartDate !== 'string' || Number.isNaN(Date.parse(input.seasonStartDate))) {
      errors.push('seasonStartDate must be null or an ISO date string');
    }
  }

  if (input.scoring !== undefined) {
    if (!isPlainObject(input.scoring)) {
      errors.push('scoring must be an object');
    } else {
      for (const k of ['requestWeight', 'tokensPerPoint', 'breadthBonusPerExtraProduct']) {
        if (input.scoring[k] !== undefined) {
          const v = input.scoring[k];
          if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
            errors.push(`scoring.${k} must be a number >= 0`);
          }
        }
      }
    }
  }

  if (input.tierPercentiles !== undefined) {
    if (!Array.isArray(input.tierPercentiles) || input.tierPercentiles.length === 0) {
      errors.push('tierPercentiles must be a non-empty array of [label, percentile] pairs');
    } else {
      let prevPct = -Infinity;
      input.tierPercentiles.forEach((row, i) => {
        if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' || typeof row[1] !== 'number') {
          errors.push(`tierPercentiles[${i}] must be a [label, percentile] pair`);
          return;
        }
        const pct = row[1];
        if (!Number.isFinite(pct) || pct < 0 || pct > 1) {
          errors.push(`tierPercentiles[${i}] percentile must be between 0 and 1`);
        } else if (pct < prevPct) {
          errors.push('tierPercentiles must be ordered from smallest to largest percentile (best tier first)');
        }
        prevPct = pct;
      });
    }
  }

  if (input.quests !== undefined) {
    if (!Array.isArray(input.quests)) {
      errors.push('quests must be an array');
    } else {
      const seenIds = new Set();
      input.quests.forEach((q, i) => {
        if (!isPlainObject(q)) {
          errors.push(`quests[${i}] must be an object`);
          return;
        }
        if (typeof q.id !== 'string' || !q.id.trim()) {
          errors.push(`quests[${i}].id is required (a non-empty string)`);
        } else if (seenIds.has(q.id)) {
          errors.push(`quests[${i}].id "${q.id}" is not unique`);
        } else {
          seenIds.add(q.id);
        }
        if (typeof q.title !== 'string' || !q.title.trim()) {
          errors.push(`quests[${i}].title is required (a non-empty string)`);
        }
        if (q.description !== undefined && typeof q.description !== 'string') {
          errors.push(`quests[${i}].description must be a string`);
        }
        if (!QUEST_METRICS.includes(q.metric)) {
          errors.push(`quests[${i}].metric must be one of: ${QUEST_METRICS.join(', ')}`);
        }
        if (typeof q.target !== 'number' || !Number.isFinite(q.target) || q.target < 0) {
          errors.push(`quests[${i}].target must be a number >= 0`);
        }
        if (q.bonusPoints !== undefined) {
          if (typeof q.bonusPoints !== 'number' || !Number.isFinite(q.bonusPoints) || q.bonusPoints < 0) {
            errors.push(`quests[${i}].bonusPoints must be a number >= 0`);
          }
        }
        if (q.scope !== undefined && !QUEST_SCOPES.includes(q.scope)) {
          errors.push(`quests[${i}].scope must be one of: ${QUEST_SCOPES.join(', ')}`);
        }
        if (q.window !== undefined && !QUEST_WINDOWS.includes(q.window)) {
          errors.push(`quests[${i}].window must be one of: ${QUEST_WINDOWS.join(', ')}`);
        }
        if (q.active !== undefined && typeof q.active !== 'boolean') {
          errors.push(`quests[${i}].active must be a boolean`);
        }
      });
    }
  }

  if (input.goal !== undefined) {
    if (!isPlainObject(input.goal)) {
      errors.push('goal must be an object');
    } else {
      const g = input.goal;
      if (g.enabled !== undefined && typeof g.enabled !== 'boolean') {
        errors.push('goal.enabled must be a boolean');
      }
      if (g.label !== undefined && typeof g.label !== 'string') {
        errors.push('goal.label must be a string');
      }
      if (g.metric !== undefined && !QUEST_METRICS.includes(g.metric)) {
        errors.push(`goal.metric must be one of: ${QUEST_METRICS.join(', ')}`);
      }
      if (g.target !== undefined) {
        if (typeof g.target !== 'number' || !Number.isFinite(g.target) || g.target < 0) {
          errors.push('goal.target must be a number >= 0');
        }
      }
      if (g.window !== undefined && !GOAL_WINDOWS.includes(g.window)) {
        errors.push(`goal.window must be one of: ${GOAL_WINDOWS.join(', ')}`);
      }
    }
  }

  return { errors };
}

/**
 * Fills in a server-generated `id` for any quest missing one. Call this
 * BEFORE validateSettings so validation can require id+title+metric+target
 * uniformly regardless of whether the admin UI supplied an id (existing
 * quests) or left it blank (new quest just added in the form).
 */
export function normalizeQuestsForSave(quests) {
  if (!Array.isArray(quests)) return quests;
  return quests.map((q) => {
    if (!isPlainObject(q)) return q;
    if (typeof q.id === 'string' && q.id.trim()) return q;
    return { ...q, id: crypto.randomUUID() };
  });
}

/** Merge a validated patch into current settings, stamp metadata, and persist it. */
export async function saveSettings(patch, adminEmail) {
  const base = getSettings();
  const merged = { ...base, ...patch };
  if (patch.scoring) {
    merged.scoring = { ...base.scoring, ...patch.scoring };
  }
  merged.version = 1;
  merged.updatedAt = new Date().toISOString();
  merged.updatedBy = adminEmail;

  currentSettings = merged;
  await storage.putJSON(SETTINGS_KEY, merged);
  return merged;
}
