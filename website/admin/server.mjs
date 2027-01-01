import { createServer } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { planRequest } from './plan-tools.mjs';
import { part } from './parts.mjs';
import { defaults, settings } from './settings.mjs';

const origin = 'https://cinder.inimi.dev';
const callback = origin + '/api/auth/callback';
const clientId = '1584575064739676192';
const random = () => randomBytes(32).toString('base64url');
const cookie = (key, value, seconds) =>
  '__Host-cinder-' + key + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + seconds;
const getCookie = (req, key) =>
  req.headers.cookie
    ?.split(/;\s*/)
    .find((c) => c.startsWith('__Host-cinder-' + key + '='))
    ?.split('=')[1];
const digest = (value) => createHash('sha256').update(value).digest('base64url');

export function server({ owner, file, stats, request = fetch, planSite = null, logins = 10000 }) {
  if (typeof owner !== 'string' || !/^[0-9]{17,20}$/.test(owner))
    throw Error('Missing Discord owner ID');
  const pending = new Map(),
    sessions = new Map();
  let history = existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8'))
    : [{ revision: 0, at: null, settings: defaults }];
  // Backfill new fields on history and preserve them for older editor clients.
  function upgrade(value, base = defaults) {
    const { mapReviews, announcementType, announcementTitle, announcementEnabled } = base;
    const { pluginAuthors, pluginCredits } = base;
    const { pinEnabled, pinOwn, pinWord, pinText, pinTone, pinRelease, planned } = base;
    return settings({
      mapReviews,
      announcementType,
      announcementTitle,
      announcementEnabled,
      pluginAuthors,
      pluginCredits,
      pinEnabled,
      pinOwn,
      pinWord,
      pinText,
      pinTone,
      pinRelease,
      planned,
      ...value,
    });
  }
  for (const record of history) record.settings = upgrade(record.settings);
  // What everybody may see.
  function published() {
    const { revision, at, settings: site } = history[0];
    const settings = { ...site };
    if (!site.announcementEnabled || !site.announcement.trim())
      Object.assign(settings, { announcement: '', announcementTitle: '' });
    if (!site.pinEnabled) Object.assign(settings, { pinWord: '', pinText: '' });
    if (site.planned.show !== 'own') settings.planned = { ...defaults.planned, show: site.planned.show };
    // The editor keeps the name and link of an author who isn't shown. Nobody else gets them.
    settings.pluginAuthors = Object.fromEntries(
      Object.entries(site.pluginAuthors).map(([id, author]) => [
        id,
        author.show === 'shown' ? author : { name: '', link: '', show: author.show },
      ]),
    );
    return { revision, at, settings };
  }
  function save(next) {
    const updated = [
      { revision: history[0].revision + 1, at: new Date().toISOString(), settings: next },
      ...history.slice(0, 50),
    ];
    writeFileSync(file + '.tmp', JSON.stringify(updated), { mode: 0o600, flush: true });
    renameSync(file + '.tmp', file);
    history = updated;
    return history[0];
  }
  const api = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const send = (status, body = {}) => {
      res.writeHead(status);
      res.end(JSON.stringify(body));
    };
    const redirect = (location) => {
      res.writeHead(303, { Location: location });
      res.end();
    };
    try {
      const now = Date.now();
      for (const queue of [pending, sessions])
        for (const [id, item] of queue) if (item.expires <= now) queue.delete(id);
      const { pathname, searchParams } = new URL(req.url, origin);
      const get = req.method === 'GET';
      if (get && pathname === '/api/site') {
        return send(200, published());
      }
      // nginx asks for these and puts them into the pages. Visitors can't.
      if (get && pathname.startsWith('/page/')) {
        const html = part(pathname.slice(6), published(), searchParams.get('release'));
        if (html === undefined) return send(404);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.end(html);
      }
      if (get && pathname === '/api/auth/login') {
        // The oldest makes room: however many are begun, a new one can always be finished.
        while (pending.size >= logins) pending.delete(pending.keys().next().value);
        const state = random(),
          verifier = random(),
          browser = random();
        pending.set(state, { verifier, browser, expires: now + 600000 });
        res.setHeader('Set-Cookie', cookie('login', browser, 600));
        const args = new URLSearchParams({
          response_type: 'code',
          client_id: clientId,
          scope: 'identify',
          redirect_uri: callback,
          state,
          code_challenge: digest(verifier),
          code_challenge_method: 'S256',
        });
        return redirect('https://discord.com/oauth2/authorize?' + args);
      }
      if (get && pathname === '/api/auth/callback') {
        const state = searchParams.get('state'),
          code = searchParams.get('code');
        const login = pending.get(state);
        if (!login || getCookie(req, 'login') !== login.browser) return redirect('/admin?error=state');
        pending.delete(state);
        res.setHeader('Set-Cookie', cookie('login', '', 0));
        if (!code || code.length > 1024) return redirect('/admin?error=cancelled');
        const token = await request('https://discord.com/api/v10/oauth2/token', {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(10000),
          body: new URLSearchParams({
            client_id: clientId,
            grant_type: 'authorization_code',
            code,
            redirect_uri: callback,
            code_verifier: login.verifier,
          }),
        });
        if (!token.ok) return redirect('/admin?error=discord');
        const { access_token } = await token.json();
        if (!access_token) return redirect('/admin?error=discord');
        const identity = await request('https://discord.com/api/v10/users/@me', {
          headers: { Authorization: 'Bearer ' + access_token },
          redirect: 'error',
          signal: AbortSignal.timeout(10000),
        });
        if (!identity.ok) return redirect('/admin?error=discord');
        const { id, username } = await identity.json();
        if (id !== owner) return redirect('/admin?error=denied');
        const session = random();
        sessions.set(digest(session), { id, username, expires: now + 8 * 3600000, csrf: random() });
        res.setHeader('Set-Cookie', [cookie('login', '', 0), cookie('session', session, 28800)]);
        return redirect('/admin');
      }
      const key = digest(getCookie(req, 'session') || '');
      const user = sessions.get(key);
      if (user?.id !== owner) return send(401);
      const panel = () => ({
        username: user.username,
        ownerId: user.id,
        csrf: user.csrf,
        ...history[0],
        history: history.slice(1).map(({ revision, at }) => ({ revision, at })),
      });
      if (get && pathname === '/api/admin') return send(200, panel());
      if (get && pathname === '/api/admin/stats')
        return stats && existsSync(stats) ? send(200, JSON.parse(readFileSync(stats, 'utf8'))) : send(404);
      if (
        req.method !== 'POST' ||
        req.headers.origin !== origin ||
        req.headers['x-cinder-csrf'] !== user.csrf
      )
        return send(403);
      if (pathname === '/api/auth/logout') {
        sessions.delete(key);
        res.setHeader('Set-Cookie', cookie('session', '', 0));
        return send(200);
      }
      const plans = pathname === '/admin/mcp' && typeof planSite === 'function';
      if (!plans && pathname !== '/api/admin') return send(404);
      if (req.headers['content-type'] !== 'application/json') return send(415);
      const parts = [];
      let size = 0;
      for await (const part of req) {
        size += part.length;
        if (size > 256 * 1024) return send(413);
        parts.push(part);
      }
      // A slow request can outlive the session or finish after logout.
      if (sessions.get(key) !== user || user.expires <= Date.now()) return send(401);
      if (plans) {
        let message;
        try {
          message = JSON.parse(Buffer.concat(parts).toString());
        } catch {
          return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        }
        const reply = planRequest(message, history, save, planSite());
        if (!reply) { res.writeHead(202); return res.end(); }
        return send(200, reply);
      }
      let next;
      try {
        const data = JSON.parse(Buffer.concat(parts).toString());
        if (data.revision !== history[0].revision) return send(409);
        const value =
          data.restore === undefined
            ? data.settings
            : history.find((h) => h.revision === data.restore)?.settings;
        next = upgrade(value, history[0].settings);
      } catch {
        return send(400);
      }
      save(next);
      return send(200, panel());
    } catch {
      if (req.url.startsWith('/api/auth/callback')) return redirect('/admin?error=discord');
      return send(500);
    }
  });
  api.requestTimeout = 15000;
  return api;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  // systemd sets STATE_DIRECTORY for a service with StateDirectory=.
  server({
    owner: process.env.CINDER_OWNER_ID,
    file: join(process.env.STATE_DIRECTORY, 'history.json'),
    stats: process.env.CINDER_STATS,
    // Only enable alongside a matching website build. The public docs service remains read-only.
    planSite: process.env.CINDER_OWNER_PLANS === '1' && process.env.CINDER_SITE_BUILD ? () => {
      const root = process.env.CINDER_SITE_BUILD;
      const release = JSON.parse(readFileSync(join(root, 'components/release.json'), 'utf8'));
      const { planned: built } = JSON.parse(readFileSync(join(root, 'generated/changelog.json'), 'utf8'));
      return { release, built };
    } : null,
  }).listen(37194, '127.0.0.1');
}
