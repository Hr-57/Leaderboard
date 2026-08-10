// Bearer-secret auth for the push ingest endpoint. Deliberately separate from
// viewer auth (Google OAuth + session) since the pusher is a machine, not a person.

import crypto from 'node:crypto';

/**
 * Constant-time string comparison. Hashing both sides first sidesteps the
 * length check that crypto.timingSafeEqual would otherwise throw on when the
 * two inputs differ in length (which itself would leak a timing signal).
 */
function timingSafeEqualStr(a, b) {
  const ah = crypto.createHash('sha256').update(String(a)).digest();
  const bh = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ah, bh);
}

/**
 * Reusable check (not a middleware) for "does this request carry a valid
 * `Authorization: Bearer <expectedSecret>` header?". Used both by
 * requireIngestSecret below and by GET /api/settings, which accepts either
 * this bearer secret (the collector) OR an admin session (a human).
 */
export function hasValidBearer(req, expectedSecret) {
  const header = req.get('authorization') || '';
  const match = header.match(/^Bearer (.+)$/);
  const token = match ? match[1] : null;
  return Boolean(expectedSecret && token && timingSafeEqualStr(token, expectedSecret));
}

export function requireIngestSecret(expectedSecret) {
  return (req, res, next) => {
    if (!hasValidBearer(req, expectedSecret)) {
      return res.status(401).json({ error: 'unauthorized' });
    }
    return next();
  };
}
