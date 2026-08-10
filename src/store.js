// In-memory leaderboard payload cache, backed by durable storage (DigitalOcean
// Spaces, or local disk in dev - see storage.js) so the latest standings
// survive a restart/redeploy. This module does NOT compute anything - it
// only stores whatever the external pusher job already computed.

import { getStorage } from './storage.js';

const PAYLOAD_KEY = 'latest-payload.json';

const storage = getStorage();

let latestPayload = null;

/** Load a previously persisted payload from storage at boot, if present. */
export async function loadFromDisk() {
  try {
    const payload = await storage.getJSON(PAYLOAD_KEY);
    if (payload) {
      latestPayload = payload;
      console.log(`[store] loaded existing payload from storage (${storage.name})`);
    } else {
      console.log('[store] no existing payload in storage yet - warming up');
    }
  } catch (err) {
    console.warn(`[store] failed to load existing payload: ${err.message}`);
  }
}

/** Returns the current in-memory payload, or null if nothing has been pushed yet. */
export function getPayload() {
  return latestPayload;
}

/** Store a new payload in memory and persist it durably. */
export async function setPayload(payload) {
  latestPayload = payload;
  try {
    await storage.putJSON(PAYLOAD_KEY, payload);
  } catch (err) {
    // Persistence failing shouldn't take down ingest - the in-memory copy is
    // still authoritative until the next successful push or a restart.
    console.error(`[store] failed to persist payload to storage: ${err.message}`);
  }
}
