// Guardian: consent-based live sharing between two registered people.
// Rule that everything here enforces: nobody sees anything unless the person sharing
// accepted the request, allowed that kind of access, and has sharing switched on right now.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomInt, randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4310);
const HOST = process.env.HOST || '127.0.0.1';
const DATA = process.env.DATA_DIR || path.join(root, 'data');
const ICE = process.env.ICE_SERVERS ? JSON.parse(process.env.ICE_SERVERS) : [];
const KINDS = ['camera', 'mic', 'location'];
const DAY = 864e5;
const SESSION_DAYS = 400; // stay signed in about a year (browsers cap cookies near this)

// Sends the sign-in code by email. Turns on when BREVO_API_KEY is set (see DEPLOY.md).
// Until then it stays off and the code is shown on screen, which is only safe on your own computer.
const sendEmail = process.env.BREVO_API_KEY
  ? async (to, code) => {
      const r = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': process.env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          sender: { email: process.env.MAIL_FROM, name: 'Guardian' },
          to: [{ email: to }],
          subject: 'Your Guardian code',
          textContent: `Your Guardian sign-in code is ${code}. It expires in 5 minutes. If you did not ask for it, you can ignore this email.`
        })
      });
      if (!r.ok) throw new Fail(502, 'Could not send the code by email. Try again in a moment.');
    }
  : null;
if (!sendEmail && !['127.0.0.1', '::1', 'localhost'].includes(HOST)) {
  console.error('Refusing to start: sign-in codes are shown on screen, so anyone could sign in as anyone.\nSet BREVO_API_KEY (a free email service) before using a public HOST. See DEPLOY.md.');
  process.exit(1);
}

/* ---------- storage ---------- */
// Free online storage (Upstash). When set, the data lives there and survives restarts.
// On a host with no permanent disk (like Render's free plan), set these so nobody is logged out
// when the app restarts. See DEPLOY.md.
const KV = (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN)
  ? { url: process.env.UPSTASH_REDIS_REST_URL.replace(/\/+$/, ''), token: process.env.UPSTASH_REDIS_REST_TOKEN, key: process.env.KV_KEY || 'guardian:db' }
  : null;
async function kvLoad() {
  const r = await fetch(`${KV.url}/get/${KV.key}`, { headers: { Authorization: `Bearer ${KV.token}` } });
  if (!r.ok) throw new Error('storage read failed: ' + r.status);
  const { result } = await r.json();
  return result ? JSON.parse(result) : null;
}
let kvBusy = false, kvAgain = false;
function kvFlush() { // write the whole db, one write at a time, newest wins
  if (!KV) return;
  if (kvBusy) { kvAgain = true; return; }
  kvBusy = true; kvAgain = false;
  fetch(`${KV.url}/set/${KV.key}`, { method: 'POST', headers: { Authorization: `Bearer ${KV.token}` }, body: JSON.stringify(db) })
    .then(r => { if (!r.ok) console.error('storage write failed:', r.status); })
    .catch(e => console.error('storage write failed:', e))
    .finally(() => { kvBusy = false; if (kvAgain) kvFlush(); });
}

fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
const file = path.join(DATA, 'db.json');
let db = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { users: {}, sessions: {}, links: {}, alerts: {} };
function save() {
  fs.writeFileSync(file + '.tmp', JSON.stringify(db), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
  kvFlush();
}

/* ---------- memory only: codes, open pages, live sharing, locations ---------- */
const codes = new Map(); // email -> {code, until, tries}
const sends = new Map(); // email -> [times]
const conns = new Map(); // connection id -> {id, user, session, res}
const live = new Map(); // user id -> {conn, kinds, watchers: Map(connection id -> {link, view}), loc}

class Fail extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const need = (ok, status, msg) => { if (!ok) throw new Fail(status, msg); };
const hash = s => createHash('sha256').update(s).digest('hex');
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const pick = o => Object.fromEntries(KINDS.map(k => [k, o?.[k] === true]));
const links = () => Object.values(db.links);
const byEmail = e => Object.values(db.users).find(u => u.email === e);

function emailOf(v) {
  const e = str(v, 120).toLowerCase();
  need(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e), 400, 'Enter an email like name@example.com.');
  return e;
}

function emit(conn, type, data) { conn?.res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`); }
function push(...ids) {
  for (const id of new Set(ids)) if (db.users[id]) {
    const s = stateOf(id);
    for (const c of conns.values()) if (c.user === id) emit(c, 'state', s);
  }
}

function stateOf(id) {
  const me = db.users[id], mine = live.get(id);
  const watching = l => !!mine && [...mine.watchers.values()].some(w => w.link === l.id);
  return {
    me: { name: me.name, email: me.email },
    live: mine ? mine.kinds : null,
    incoming: links().filter(l => l.email === me.email && l.status !== 'declined').map(l => ({
      id: l.id, status: l.status, name: db.users[l.viewer].name, email: db.users[l.viewer].email,
      perms: l.perms, watching: watching(l), views: l.views.slice(-5).reverse(), check: l.check })),
    outgoing: links().filter(l => l.viewer === id).map(l => {
      const ok = l.status === 'active', them = ok && byEmail(l.email), on = them && live.get(them.id);
      return { id: l.id, status: l.status, email: l.email, name: them ? them.name : null, perms: l.perms,
        live: on ? KINDS.filter(k => on.kinds[k] && l.perms[k]) : [], check: ok ? l.check : null };
    }),
    alerts: Object.values(db.alerts).filter(a => id in a.to).map(a => ({
      id: a.id, name: db.users[a.from].name, email: db.users[a.from].email, at: a.at, safe: a.safe, loc: a.to[id] ? a.loc : null })),
    sos: Object.values(db.alerts).some(a => a.from === id && !a.safe)
  };
}

/* ---------- live sharing ---------- */
function endWatch(sharer, connId, reason) {
  const s = live.get(sharer), w = s?.watchers.get(connId);
  if (!w) return;
  s.watchers.delete(connId);
  w.view.end = Date.now();
  save();
  emit(conns.get(connId), 'ended', { link: w.link, reason });
  emit(conns.get(s.conn), 'unwatch', { conn: connId });
}
function endLink(link, reason) {
  const sharer = byEmail(link.email), s = sharer && live.get(sharer.id);
  if (s) for (const [c, w] of [...s.watchers]) if (w.link === link.id) endWatch(sharer.id, c, reason);
}
const viewersOf = id => links().filter(l => l.status === 'active' && l.email === db.users[id]?.email).map(l => l.viewer);
function stopLive(id) {
  const s = live.get(id);
  if (!s) return;
  for (const c of [...s.watchers.keys()]) endWatch(id, c, 'They stopped sharing.');
  live.delete(id);
  push(id, ...viewersOf(id));
}
function closeConn(c) {
  if (!conns.delete(c.id)) return;
  for (const [id, s] of [...live]) {
    if (s.conn === c.id) stopLive(id);
    else if (s.watchers.has(c.id)) { endWatch(id, c.id, ''); push(id); }
  }
}

/* ---------- actions ---------- */
const mineIn = (me, id) => { const l = db.links[str(id, 40)]; need(l && l.email === me.email, 404, 'That connection no longer exists.'); return l; };
const mineOut = (me, id) => { const l = db.links[str(id, 40)]; need(l && l.viewer === me.id, 404, 'That connection no longer exists.'); return l; };
const connOf = (me, id) => { const c = conns.get(str(id, 40)); need(c && c.user === me.id, 409, 'Reconnecting. Try again in a moment.'); return c; };
function place(b) {
  const lat = b?.lat, lng = b?.lng;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng, acc: Number.isFinite(b.acc) ? Math.round(b.acc) : null, at: Date.now() };
}

const open = {
  async code(b) {
    const email = emailOf(b.email), now = Date.now();
    const recent = (sends.get(email) || []).filter(t => now - t < 6e5);
    need(recent.length < 5, 429, 'Too many codes for this email. Wait ten minutes.');
    sends.set(email, [...recent, now]);
    const code = String(randomInt(1e6)).padStart(6, '0');
    codes.set(email, { code, until: now + 3e5, tries: 0 });
    if (sendEmail) { await sendEmail(email, code); return { email }; }
    return { email, testCode: code };
  },
  verify(b, ctx) {
    const email = emailOf(b.email), c = codes.get(email), given = str(b.code, 10);
    need(c && c.until > Date.now(), 400, 'That code has expired. Get a new one.');
    need(c.tries++ < 5, 429, 'Too many wrong tries. Get a new code.');
    need(given.length === 6 && timingSafeEqual(Buffer.from(hash(given)), Buffer.from(hash(c.code))), 400, 'That code is not right.');
    let u = byEmail(email);
    if (!u) {
      const name = str(b.name, 40);
      if (!name) { c.tries = 0; return { needName: true }; }
      u = { id: randomUUID(), email, name, at: Date.now() };
      db.users[u.id] = u;
    }
    codes.delete(email);
    const token = randomBytes(32).toString('base64url');
    db.sessions[hash(token)] = { user: u.id, until: Date.now() + SESSION_DAYS * DAY };
    save();
    ctx.cookie(token, SESSION_DAYS * 86400);
    return { ok: true };
  }
};

const authed = {
  signout(b, me, ctx) {
    delete db.sessions[ctx.session]; save(); ctx.cookie('', 0);
    for (const c of [...conns.values()]) if (c.session === ctx.session) { closeConn(c); c.res.end(); }
  },
  deleteAccount(b, me, ctx) {
    need(b.email && emailOf(b.email) === me.email, 400, 'Type your own email to confirm.');
    stopLive(me.id);
    const touched = [];
    for (const l of links()) if (l.viewer === me.id || l.email === me.email) {
      endLink(l, 'This connection was removed.');
      touched.push(l.viewer, byEmail(l.email)?.id);
      delete db.links[l.id];
    }
    for (const a of Object.values(db.alerts)) { if (a.from === me.id) { touched.push(...Object.keys(a.to)); delete db.alerts[a.id]; } else delete a.to[me.id]; }
    for (const [k, s] of Object.entries(db.sessions)) if (s.user === me.id) delete db.sessions[k];
    delete db.users[me.id];
    save(); ctx.cookie('', 0);
    for (const c of [...conns.values()]) if (c.user === me.id) { closeConn(c); c.res.end(); }
    push(...touched.filter(Boolean));
  },
  request(b, me) {
    const email = emailOf(b.email);
    need(email !== me.email, 400, 'That is your own email.');
    const old = links().find(l => l.viewer === me.id && l.email === email);
    need(!old || old.status === 'declined', 409, 'You already have a request or connection with this email.');
    need(!old || Date.now() - old.at > DAY, 429, 'They said no. You can ask again after a day.');
    need(links().filter(l => l.viewer === me.id && l.status === 'pending').length < 10, 429, 'You have ten requests waiting. Cancel one first.');
    if (old) delete db.links[old.id];
    const l = { id: randomUUID(), viewer: me.id, email, status: 'pending', perms: pick({}), views: [], check: null, at: Date.now() };
    db.links[l.id] = l; save();
    push(me.id, byEmail(email)?.id);
  },
  accept(b, me) {
    const l = mineIn(me, b.link), perms = pick(b.perms);
    need(l.status === 'pending', 409, 'You already answered this request.');
    need(KINDS.some(k => perms[k]), 400, 'Choose at least one thing to share, or say no.');
    Object.assign(l, { status: 'active', perms, at: Date.now() }); save(); push(me.id, l.viewer);
  },
  decline(b, me) {
    const l = mineIn(me, b.link);
    need(l.status === 'pending', 409, 'You already answered this request.');
    Object.assign(l, { status: 'declined', at: Date.now() }); save(); push(me.id, l.viewer);
  },
  perms(b, me) {
    const l = mineIn(me, b.link);
    need(l.status === 'active', 409, 'Accept the request first.');
    l.perms = pick(b.perms); save();
    endLink(l, 'They changed what you can see. Open it again to continue.');
    push(me.id, l.viewer);
  },
  remove(b, me) { // either side can end it
    const l = db.links[str(b.link, 40)];
    need(l && (l.viewer === me.id || l.email === me.email), 404, 'That connection no longer exists.');
    // A "no" stays on record while its one-day wait runs, so it can't be cleared to ask again.
    need(l.status !== 'declined' || Date.now() - l.at > DAY, 409, 'You can clear this after a day.');
    endLink(l, 'This connection was removed.');
    const sharer = byEmail(l.email)?.id;
    delete db.links[l.id];
    for (const a of Object.values(db.alerts)) if (a.from === sharer) delete a.to[l.viewer];
    save(); push(me.id, l.viewer, sharer);
  },
  start(b, me) {
    const c = connOf(me, b.conn), kinds = pick(b.kinds);
    need(KINDS.some(k => kinds[k]), 400, 'Choose at least one thing to share.');
    stopLive(me.id);
    live.set(me.id, { conn: c.id, kinds, watchers: new Map(), loc: null });
    push(me.id, ...viewersOf(me.id));
  },
  stop(b, me) { stopLive(me.id); },
  watch(b, me) {
    const c = connOf(me, b.conn), l = mineOut(me, b.link);
    need(l.status === 'active', 403, 'They have not accepted yet.');
    const sharer = byEmail(l.email), s = live.get(sharer.id);
    const kinds = s ? KINDS.filter(k => s.kinds[k] && l.perms[k]) : [];
    need(kinds.length, 409, 'They are not sharing with you right now.');
    for (const [id, other] of live) if (other.watchers.has(c.id)) { endWatch(id, c.id, ''); push(id); }
    const view = { at: Date.now(), end: null };
    l.views = [...l.views, view].slice(-20); save();
    s.watchers.set(c.id, { link: l.id, view });
    emit(conns.get(s.conn), 'watch', { conn: c.id, link: l.id, perms: l.perms });
    push(sharer.id);
    return { kinds, loc: kinds.includes('location') ? s.loc : null };
  },
  unwatch(b, me) {
    const c = connOf(me, b.conn);
    for (const [id, s] of live) if (s.watchers.has(c.id)) { endWatch(id, c.id, ''); push(id); }
  },
  signal(b, me) { // passes video call setup between a sharer and someone watching them, nobody else
    const from = connOf(me, b.conn), to = conns.get(str(b.to, 40));
    const paired = to && [...live.values()].some(s => (s.conn === from.id && s.watchers.has(to.id)) || (s.conn === to.id && s.watchers.has(from.id)));
    need(paired, 403, 'Not connected.');
    emit(to, 'signal', { from: from.id, desc: { type: str(b.desc?.type, 10), sdp: String(b.desc?.sdp || '') } });
  },
  location(b, me) { // latest position only, kept in memory, never written to disk
    const s = live.get(me.id), loc = place(b);
    need(s?.kinds.location, 409, 'Location sharing is off.');
    need(loc, 400, 'Bad location.');
    s.loc = loc;
    for (const [c, w] of s.watchers) if (db.links[w.link]?.perms.location) emit(conns.get(c), 'location', loc);
  },
  check(b, me) {
    const l = mineOut(me, b.link);
    need(l.status === 'active', 403, 'They have not accepted yet.');
    need(!l.check || l.check.ok || Date.now() - l.check.at > 6e4, 429, 'You just asked. Give them a minute.');
    l.check = { at: Date.now(), ok: null }; save(); push(me.id, byEmail(l.email).id);
  },
  ok(b, me) {
    const l = mineIn(me, b.link);
    if (l.check && !l.check.ok) { l.check.ok = Date.now(); save(); push(me.id, l.viewer); }
  },
  sos(b, me) {
    const to = Object.fromEntries(links().filter(l => l.status === 'active' && l.email === me.email).map(l => [l.viewer, l.perms.location]));
    need(Object.keys(to).length, 409, 'Nobody is connected to you yet, so there is no one to alert.');
    for (const a of Object.values(db.alerts)) if (a.from === me.id) delete db.alerts[a.id];
    const a = { id: randomUUID(), from: me.id, at: Date.now(), safe: null, loc: place(b.loc), to };
    db.alerts[a.id] = a; save(); push(me.id, ...Object.keys(to));
    return { count: Object.keys(to).length };
  },
  safe(b, me) {
    for (const a of Object.values(db.alerts)) if (a.from === me.id && !a.safe) { a.safe = Date.now(); a.loc = null; save(); push(me.id, ...Object.keys(a.to)); }
  },
  dismiss(b, me) {
    const a = db.alerts[str(b.alert, 40)];
    if (a && me.id in a.to) { delete a.to[me.id]; save(); push(me.id); }
  }
};

/* ---------- web server ---------- */
const FILES = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] };
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; media-src 'self' blob: mediastream:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=(self)',
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store'
};

const cookieStr = (v, age) => `guardian=${v}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${process.env.HTTPS === '1' ? '; Secure' : ''}`;
function sessionOf(req) {
  const token = /(?:^|;\s*)guardian=([\w-]+)/.exec(req.headers.cookie || '')?.[1];
  const key = token && hash(token), s = key && db.sessions[key];
  return s && s.until > Date.now() && db.users[s.user] ? { key, token, me: db.users[s.user] } : null;
}
// Keep an active person signed in: push the expiry back out, at most once a day.
function touch(s, res) {
  const sess = s && db.sessions[s.key];
  if (!sess || sess.until - Date.now() > (SESSION_DAYS - 1) * DAY) return;
  sess.until = Date.now() + SESSION_DAYS * DAY;
  save();
  res.setHeader('Set-Cookie', cookieStr(s.token, SESSION_DAYS * 86400));
}
async function body(req) {
  need((req.headers['content-type'] || '').startsWith('application/json'), 415, 'Send JSON.');
  let size = 0; const parts = [];
  for await (const p of req) { need((size += p.length) <= 2e5, 413, 'Too large.'); parts.push(p); }
  try { const b = JSON.parse(Buffer.concat(parts).toString() || '{}'); return b && typeof b === 'object' ? b : {}; } catch { throw new Fail(400, 'Bad JSON.'); }
}

const server = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
  const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data ?? { ok: true })); };
  try {
    const url = new URL(req.url, 'http://x').pathname;
    if (req.method === 'GET' && FILES[url]) {
      const [name, type] = FILES[url];
      res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
      return res.end(fs.readFileSync(path.join(root, 'public', name)));
    }
    const s = sessionOf(req);
    touch(s, res);
    if (req.method === 'GET' && url === '/api/me') return send(200, { state: s ? stateOf(s.me.id) : null, ice: ICE });
    if (req.method === 'GET' && url === '/api/events') {
      need(s, 401, 'Sign in first.');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
      const c = { id: randomUUID(), user: s.me.id, session: s.key, res };
      conns.set(c.id, c);
      emit(c, 'hello', { conn: c.id });
      emit(c, 'state', stateOf(c.user));
      res.on('close', () => closeConn(c));
      return;
    }
    const act = req.method === 'POST' && url.startsWith('/api/') && url.slice(5);
    need(act && (Object.hasOwn(open, act) || Object.hasOwn(authed, act)), 404, 'Not found.');
    if (req.headers.origin) need(URL.parse(req.headers.origin)?.host === req.headers.host, 403, 'Wrong site.');
    const b = await body(req);
    const ctx = { session: s?.key, cookie: (v, age) => res.setHeader('Set-Cookie', cookieStr(v, age)) };
    if (Object.hasOwn(open, act)) return send(200, await open[act](b, ctx));
    need(s, 401, 'Sign in first.');
    send(200, await authed[act](b, s.me, ctx));
  } catch (e) {
    if (!(e instanceof Fail)) console.error(e);
    if (res.headersSent) res.end(); else send(e.status || 500, { error: e instanceof Fail ? e.message : 'Something went wrong. Try again.' });
  }
});
setInterval(() => { for (const c of conns.values()) c.res.write(': ping\n\n'); }, 15e3).unref();

async function start() {
  if (KV) {
    try {
      const loaded = await kvLoad();
      if (loaded) db = loaded;        // bring back everyone from storage
      else kvFlush();                 // first run: seed storage with the current data
      console.log('Storage: online (data survives restarts).');
    } catch (e) {
      console.error('Refusing to start: could not reach the storage set in UPSTASH_REDIS_REST_URL.\n', e.message);
      process.exit(1);
    }
  }
  server.listen(PORT, HOST, () => console.log(`Guardian is running at http://localhost:${PORT}`));
}
start();
