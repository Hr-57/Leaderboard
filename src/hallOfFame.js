// Season Hall of Fame: a durable list of past season champions, persisted
// via the same storage abstraction used for the payload/settings (Spaces in
// prod, disk in dev - see storage.js). Appended to whenever /api/ingest
// carries a `justEndedSeason`, deduped by seasonId so a retried/duplicate
// collector push for the same ended season never double-adds its champion.

import { getStorage } from './storage.js';

const HOF_KEY = 'hall-of-fame.json';

const storage = getStorage();

let hallOfFame = [];

/** Load the persisted hall of fame from storage at boot. */
export async function loadHallOfFame() {
  try {
    const stored = await storage.getJSON(HOF_KEY);
    hallOfFame = Array.isArray(stored) ? stored : [];
    console.log(`[hall-of-fame] loaded ${hallOfFame.length} past champion(s) from storage`);
  } catch (err) {
    console.warn(`[hall-of-fame] failed to load: ${err.message}`);
    hallOfFame = [];
  }
}

/**
 * Returns the current in-memory hall of fame list, oldest-recorded first
 * (append order). Callers that want newest-first (e.g. the API response)
 * should reverse a copy - this function does not mutate or reorder.
 */
export function getHallOfFame() {
  return hallOfFame;
}

/**
 * Append a just-ended season's champion, deduped by seasonId. Returns true
 * if a new entry was recorded, false if that seasonId was already present
 * (already recorded) or the input was malformed.
 */
export async function appendChampionIfNew(justEndedSeason) {
  if (!justEndedSeason || typeof justEndedSeason !== 'object') return false;
  const { id, label, champion } = justEndedSeason;
  if (!id || !champion || typeof champion !== 'object') return false;

  if (hallOfFame.some((entry) => entry.seasonId === id)) {
    return false; // already recorded - dedupe
  }

  const entry = {
    seasonId: id,
    label: label || String(id),
    championName: champion.name || champion.email || 'Unknown',
    championEmail: champion.email || null,
    points: typeof champion.points === 'number' ? champion.points : null,
    recordedAt: new Date().toISOString(),
  };

  hallOfFame = [...hallOfFame, entry];
  await storage.putJSON(HOF_KEY, hallOfFame);
  console.log(`[hall-of-fame] recorded champion for season "${entry.seasonId}": ${entry.championName}`);
  return true;
}
