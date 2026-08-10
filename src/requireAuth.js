// Middleware guarding viewer-facing API routes. Ingest has its own, separate
// bearer-secret auth (see ingestAuth.js) and is intentionally exempt from this.

// DEV ONLY — never enabled in .do/app.yaml
export const DEV_FAKE_VIEWER = { email: 'hardik@vmukti.com', name: 'Hardik' };

export function requireAuth(req, res, next) {
  // DEV ONLY — never enabled in .do/app.yaml
  if (process.env.DEV_AUTH_BYPASS === '1' && process.env.NODE_ENV !== 'production') {
    if (req.session) {
      req.session.user = req.session.user || DEV_FAKE_VIEWER;
    }
    return next();
  }
  if (req.session && req.session.user) {
    return next();
  }
  return res.status(401).json({ error: 'unauthorized' });
}
