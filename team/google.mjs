import { createHash } from 'node:crypto';
import { fail } from '../lib/files.mjs';
import { immediate } from './ledger.mjs';
import { token } from './pages.mjs';

const digest = value => createHash('sha256').update(value).digest('base64url');
const callback = '/api/auth/google/callback';
const lifetime = 10 * 60000;

export function googleSignIn({ googleId, googleSecret, googleURL, publicURL }, baseURL) {
  if (!googleId && !googleSecret) return;
  if (![googleId,googleSecret].every(value => value && /^[!-~]{1,512}$/.test(value)))
    fail('Check the Google sign-in settings.');
  if (googleURL !== undefined && !/^http:\/\/127\.0\.0\.1:\d+$/.test(googleURL))
    fail('Use a local Google test server.');
  const authorize = googleURL ? googleURL + '/authorize' : 'https://accounts.google.com/o/oauth2/v2/auth';
  const exchange = googleURL ? googleURL + '/token' : 'https://oauth2.googleapis.com/token';
  const profile = googleURL ? googleURL + '/userinfo' : 'https://openidconnect.googleapis.com/v1/userinfo';
  const redirect_uri = baseURL + callback;
  const cookie = publicURL ? '__Host-studio-google=' : 'studio-google=';
  const attributes = '; HttpOnly; SameSite=Lax; Path=' + (publicURL ? '/; Secure' : callback);
  const refused = () => fail('Google sign-in failed. Try again or use an email code.',401);

  function start(db, res, input) {
    if (input.terms !== true) fail('Agree to the terms first.');
    const state = token(), verifier = token(), now = Date.now();
    immediate(db, () => {
      db.prepare('DELETE FROM googleFlows WHERE agreed<=?').run(now - lifetime);
      db.prepare('INSERT INTO googleFlows(flow,agreed) VALUES(?,?)').run(digest(state + '.' + verifier), now);
    });
    res.setHeader('Set-Cookie', cookie + verifier + attributes + '; Max-Age=600');
    const params = new URLSearchParams({ client_id:googleId, redirect_uri, response_type:'code',
      scope:'openid email profile', state, code_challenge:digest(verifier), code_challenge_method:'S256' });
    return { url:authorize + '?' + params };
  }

  async function finish(db, query, req) {
    const params = new URLSearchParams(query);
    const state = params.get('state'), code = params.get('code');
    const verifier = req.headers.cookie?.split(/;\s*/).find(c => c.startsWith(cookie))?.slice(cookie.length);
    if (!verifier || !code || !state || params.has('error') || params.getAll('state').length !== 1 ||
        params.getAll('code').length !== 1) refused();
    // Claim once across workers, before contacting Google. Keep only short-lived digests.
    const row = db.prepare(`UPDATE OR IGNORE googleFlows SET code=?
      WHERE flow=? AND code IS NULL AND agreed>? RETURNING agreed`)
      .get(digest(code), digest(state + '.' + verifier), Date.now() - lifetime);
    if (!row) refused();
    try {
      const options = { redirect:'error', signal:AbortSignal.timeout(10000) };
      const response = await fetch(exchange, { ...options, method:'POST', body:new URLSearchParams({
        client_id:googleId, client_secret:googleSecret, redirect_uri, code, grant_type:'authorization_code',
        code_verifier:verifier,
      }) });
      if (!response.ok) refused();
      const { access_token } = await response.json();
      if (!access_token || typeof access_token !== 'string') refused();
      const user = await fetch(profile, { ...options, headers:{ authorization:'Bearer ' + access_token } });
      if (!user.ok) refused();
      const { email, email_verified, name } = await user.json();
      if (email_verified !== true || typeof email !== 'string') refused();
      return { email, name:typeof name === 'string' && name.trim().slice(0,80) || 'Visitor', agreed:row.agreed };
    } catch { refused(); }
  }
  return { start, finish, clear:cookie + attributes + '; Max-Age=0' };
}
