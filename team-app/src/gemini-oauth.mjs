import {randomBytes, createHash} from 'node:crypto';
import {geminiPage} from './gemini-page.mjs';

const secret = () => randomBytes(32).toString('base64url');
const hash = (value, encoding = 'hex') => createHash('sha256').update(value).digest(encoding);
const scope = 'knowledge.read';
function validScope(requested) {
  if (!requested) return true;
  if (typeof requested !== 'string' || requested.length > 512) return false;
  const parts = requested.trim().split(/\s+/).filter(Boolean);
  return parts.includes(scope) && parts.every(part => /^[\x21\x23-\x5B\x5D-\x7E]+$/.test(part));
}
const methods = ['client_secret_post', 'client_secret_basic', 'none'];
const callback = /^https:\/\/oauth-redirect(?:-sandbox|-test)?\.googleusercontent\.com\/[ra]\/[a-zA-Z0-9_-]{1,256}$/;
const grants = ['authorization_code', 'refresh_token'];
const lifetime = 28800;
const invalid = (error = 'invalid_request', status = 400) => {
  throw Object.assign(new Error(error), {status});
};

function fields(params) {
  const result = Object.create(null);
  for (const [key, value] of params) {
    if (Object.hasOwn(result, key)) invalid();
    result[key] = value;
  }
  return result;
}

async function body(req, json) {
  const type = req.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (type !== (json ? 'application/json' : 'application/x-www-form-urlencoded')) invalid();
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16384) invalid('invalid_request', 413);
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString();
  if (!json) return fields(new URLSearchParams(raw));
  let value;
  try { value = JSON.parse(raw); } catch { invalid(); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value;
}

export function geminiOAuth(auth, publicUrl) {
  if (!publicUrl?.startsWith('https://')) return null;
  const {db} = auth;
  const issuer = new URL(publicUrl).origin;
  const resource = issuer + '/mcp/gemini';
  const resources = [resource, issuer + '/mcp/hudaodao'];
  const challengeFor = (pathname = '/mcp/gemini') =>
    'Bearer resource_metadata="' + issuer + '/.well-known/oauth-protected-resource' + pathname + '", scope="' + scope + '"';
  const challenge = challengeFor('/mcp/gemini');
  db.exec(`
    CREATE TABLE IF NOT EXISTS gemini_clients(
      id TEXT PRIMARY KEY, secret_hash TEXT, redirects TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS gemini_codes(
      hash TEXT PRIMARY KEY, client TEXT NOT NULL REFERENCES gemini_clients(id),
      redirect TEXT NOT NULL, challenge TEXT NOT NULL, expires INTEGER NOT NULL,
      browser TEXT NOT NULL REFERENCES auth_sessions(hash) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS gemini_grants(
      session TEXT PRIMARY KEY REFERENCES auth_sessions(hash) ON DELETE CASCADE,
      client TEXT NOT NULL REFERENCES gemini_clients(id),
      access_hash TEXT UNIQUE NOT NULL, refresh_hash TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL);
  `);

  function register(input) {
    const redirects = input.redirect_uris;
    if (!Array.isArray(redirects) || !redirects.length || redirects.length > 12 ||
        redirects.some(uri => typeof uri !== 'string' || !callback.test(uri))) invalid('invalid_redirect_uri');
    const method = input.token_endpoint_auth_method ?? 'client_secret_basic';
    if (!methods.includes(method)) invalid('invalid_client_metadata');
    const now = Date.now();
    db.prepare('DELETE FROM gemini_codes WHERE expires<=?').run(now);
    db.prepare(`DELETE FROM auth_sessions WHERE (expires<=? OR hard_expires<=?)
      AND hash IN (SELECT session FROM gemini_grants)`).run(now, now);
    db.prepare(`DELETE FROM gemini_clients WHERE created<? AND id NOT IN (SELECT client FROM gemini_grants)
      AND id NOT IN (SELECT client FROM gemini_codes)`).run(now - 86400000);
    if (db.prepare('SELECT count(*) AS n FROM gemini_clients WHERE created>?').get(now - 60000).n >= 60) {
      invalid('temporarily_unavailable', 429);
    }
    const id = secret(), password = method === 'none' ? null : secret();
    db.prepare('INSERT INTO gemini_clients VALUES(?,?,?,?)').run(id, password && hash(password), JSON.stringify(redirects), now);
    return {client_id: id, client_id_issued_at: Math.floor(now / 1000),
      ...(password && {client_secret: password, client_secret_expires_at: 0}),
      token_endpoint_auth_method: method, redirect_uris: redirects, grant_types: grants, response_types: ['code'], scope};
  }

  function validate(p) {
    const client = db.prepare('SELECT * FROM gemini_clients WHERE id=?').get(p.client_id ?? '');
    if (!client || !JSON.parse(client.redirects).includes(p.redirect_uri)) invalid('invalid_client');
    if (p.response_type !== 'code' || !p.state || p.state.length > 8192 ||
        p.code_challenge_method !== 'S256' || !/^[a-zA-Z0-9_-]{43}$/.test(p.code_challenge ?? '')) invalid();
    if (!validScope(p.scope)) invalid('invalid_scope');
    if (p.resource && !resources.includes(p.resource)) invalid('invalid_target');
  }

  function consent(req, p, decision) {
    validate(p);
    const next = new URL(p.redirect_uri);
    next.searchParams.set('state', p.state);
    if (decision.allow === false) {
      next.searchParams.set('error', 'access_denied');
    } else {
      const cookie = /(?:^|;\s*)kb_session=([A-Za-z0-9_-]+)(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
      const user = auth.user(cookie);
      if (decision.allow !== true || !user || user.id !== decision.user_id ||
          user.status !== 'approved' || !auth.me(user).scopes.length) invalid('access_denied', 403);
      const code = secret();
      db.prepare('INSERT INTO gemini_codes VALUES(?,?,?,?,?,?)')
        .run(hash(code), p.client_id, p.redirect_uri, p.code_challenge, Date.now() + 120000, user.session_hash);
      next.searchParams.set('code', code);
    }
    return {redirect: next.href};
  }

  function clientId(req, p) {
    let id = p.client_id, password = p.client_secret;
    if (req.headers.authorization) {
      const basic = /^Basic ([a-zA-Z0-9+/=]+)$/i.exec(req.headers.authorization);
      if (!basic || password !== undefined) invalid('invalid_client', 401);
      const pair = Buffer.from(basic[1], 'base64').toString().split(':');
      if (pair.length !== 2 || (id && id !== pair[0])) invalid('invalid_client', 401);
      [id, password] = pair;
    }
    const client = db.prepare('SELECT * FROM gemini_clients WHERE id=?').get(id ?? '');
    if (!client || (client.secret_hash && client.secret_hash !== hash(password ?? ''))) invalid('invalid_client', 401);
    return id;
  }

  function exchange(req, p) {
    const client = clientId(req, p);
    if (p.resource && !resources.includes(p.resource)) invalid('invalid_target');
    if (!validScope(p.scope)) invalid('invalid_scope');
    const access = secret(), expires = Date.now() + lifetime * 1000;
    let refresh = secret();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (p.grant_type === 'authorization_code') {
        const code = db.prepare('SELECT * FROM gemini_codes WHERE hash=? AND client=? AND expires>?')
          .get(hash(p.code ?? ''), client, Date.now());
        if (!code || code.redirect !== p.redirect_uri || !/^[a-zA-Z0-9._~-]{43,128}$/.test(p.code_verifier ?? '') ||
            code.challenge !== hash(p.code_verifier, 'base64url')) invalid('invalid_grant');
        const user = auth.sessionUser(code.browser);
        if (user?.status !== 'approved') invalid('invalid_grant');
        db.prepare('DELETE FROM gemini_codes WHERE hash=?').run(code.hash);
        // Only a hash links the grant to the revocable device. Never give Google an API session.
        const session = hash(auth.session(user.id, 'Gemini（只读）').token);
        db.prepare('INSERT INTO gemini_grants VALUES(?,?,?,?,?)').run(session, client, hash(access), hash(refresh), expires);
        auth.audit(user.id, 'gemini-read', 'Gemini');
      } else if (p.grant_type === 'refresh_token') {
        const grant = db.prepare('SELECT session FROM gemini_grants WHERE refresh_hash=? AND client=?')
          .get(hash(p.refresh_token ?? ''), client);
        if (!grant || auth.sessionUser(grant.session)?.status !== 'approved') invalid('invalid_grant');
        // Keep refresh_token stable across refreshes so OpenAuth retries/concurrent refreshes
        // do not hit invalid_grant and disconnect the connector.
        db.prepare('UPDATE gemini_grants SET access_hash=?,expires=? WHERE session=?')
          .run(hash(access), expires, grant.session);
        refresh = p.refresh_token;
      } else invalid('unsupported_grant_type');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return {access_token: access, token_type: 'Bearer', expires_in: lifetime, refresh_token: refresh, scope};
  }

  function user(token) {
    const grant = db.prepare('SELECT session FROM gemini_grants WHERE access_hash=? AND expires>?').get(hash(token), Date.now());
    const account = grant && auth.sessionUser(grant.session);
    return account?.status === 'approved' ? account : null;
  }

  async function handle(req, res, url, send) {
    const path = url.pathname;
    if (req.method === 'GET') {
      if (['/.well-known/oauth-protected-resource/mcp/gemini', '/.well-known/oauth-protected-resource/mcp/hudaodao', '/.well-known/oauth-protected-resource'].includes(path)) {
        const metaResource = path.endsWith('/mcp/hudaodao') ? issuer + '/mcp/hudaodao' : resource;
        send(200, {resource: metaResource, resource_name: '胡叨叨知识库', authorization_servers: [issuer], scopes_supported: [scope], bearer_methods_supported: ['header']});
      } else if (path === '/.well-known/oauth-authorization-server') {
        send(200, {issuer, authorization_endpoint: issuer + '/oauth/authorize', token_endpoint: issuer + '/oauth/token',
          registration_endpoint: issuer + '/oauth/register', revocation_endpoint: issuer + '/oauth/revoke',
          grant_types_supported: grants, response_types_supported: ['code'], scopes_supported: [scope],
          token_endpoint_auth_methods_supported: methods, code_challenge_methods_supported: ['S256']});
      } else if (path === '/oauth/authorize') {
        validate(fields(url.searchParams));
        const nonce = secret();
        res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy': "default-src 'none'; script-src 'nonce-" + nonce +
            "'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'"});
        res.end(geminiPage(nonce));
      } else return false;
    } else if (req.method === 'POST') {
      if (path === '/oauth/register') send(201, register(await body(req, true)));
      else if (path === '/oauth/authorize') {
        if (req.headers.origin !== issuer) invalid('access_denied', 403);
        send(200, consent(req, fields(url.searchParams), await body(req, true)));
      } else if (path === '/oauth/token') send(200, exchange(req, await body(req, false)));
      else if (path === '/oauth/revoke') {
        const p = await body(req, false), client = clientId(req, p);
        const digest = hash(p.token ?? '');
        db.prepare(`DELETE FROM auth_sessions WHERE hash IN
          (SELECT session FROM gemini_grants WHERE client=? AND (refresh_hash=? OR access_hash=?))`).run(client, digest, digest);
        send(200, {});
      } else return false;
    } else return false;
    return true;
  }
  return {handle, user, challenge, challengeFor, issuer};
}
