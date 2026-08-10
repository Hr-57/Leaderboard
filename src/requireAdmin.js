// Admin allowlist gating. ADMIN_EMAILS is a comma-separated env var of the
// only accounts allowed to view/edit admin settings. Comparison is
// case-insensitive. This is a separate concern from requireAuth (which just
// checks "is this a signed-in viewer at all") - admin routes need both:
// signed in AND on the allowlist.

function parseAdminEmails(raw) {
  return String(raw || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function isAdminEmail(email, adminEmailsEnv) {
  if (!email) return false;
  return parseAdminEmails(adminEmailsEnv).includes(String(email).toLowerCase());
}

/** Express middleware. Must run after requireAuth so req.session.user exists. */
export function requireAdmin(adminEmailsEnv) {
  return (req, res, next) => {
    const email = req.session && req.session.user && req.session.user.email;
    if (isAdminEmail(email, adminEmailsEnv)) {
      return next();
    }
    return res.status(403).json({ error: 'forbidden: admin access required' });
  };
}
