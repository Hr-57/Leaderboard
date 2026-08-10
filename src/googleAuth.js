// Thin wrapper around google-auth-library's OAuth2Client so server.js stays
// readable. Handles building the consent-screen URL, exchanging the
// authorization code, and verifying the returned ID token's signature.

import { OAuth2Client } from 'google-auth-library';

export function createGoogleClient({ clientId, clientSecret, redirectUri }) {
  return new OAuth2Client({ clientId, clientSecret, redirectUri });
}

export function buildAuthUrl(client, { state, hd } = {}) {
  return client.generateAuthUrl({
    access_type: 'online',
    scope: ['openid', 'email', 'profile'],
    prompt: 'select_account',
    state,
    ...(hd ? { hd } : {}),
  });
}

export async function exchangeCodeForTokens(client, code) {
  const { tokens } = await client.getToken(code);
  return tokens;
}

/**
 * Verifies the ID token's signature/issuer/audience/expiry and returns its
 * payload. Callers MUST still check email_verified and the email domain
 * themselves - a valid signature only proves Google issued the token, not
 * that the account belongs to an allowed workspace.
 */
export async function verifyIdToken(client, idToken, audience) {
  const ticket = await client.verifyIdToken({ idToken, audience });
  return ticket.getPayload();
}
