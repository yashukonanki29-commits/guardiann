import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const PORT = 4399, base = `http://127.0.0.1:${PORT}`, dir = mkdtempSync(path.join(tmpdir(), 'guardian-'));
let proc;
before(async () => {
  proc = spawn('node', [new URL('../server.js', import.meta.url).pathname.replaceAll('%20', ' ')], { env: { ...process.env, PORT, HOST: '127.0.0.1', DATA_DIR: dir }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise(r => proc.stdout.once('data', r));
});
after(() => { proc.kill(); rmSync(dir, { recursive: true }); });

class Person {
  events = []; cookie = '';
  async post(act, b = {}, headers = {}) {
    const r = await fetch(`${base}/api/${act}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: this.cookie, ...headers }, body: JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) this.cookie = set.split(';')[0];
    return { status: r.status, ...(await r.json()) };
  }
  async join(name, email) {
    this.email = email;
    const { testCode } = await this.post('code', { email });
    assert.equal((await this.post('verify', { email, code: testCode, name })).status, 200);
    return this;
  }
  async open() {
    this.abort = new AbortController();
    const r = await fetch(`${base}/api/events`, { headers: { cookie: this.cookie }, signal: this.abort.signal });
    (async () => {
      let buf = ''; const dec = new TextDecoder();
      try { for await (const p of r.body) { buf += dec.decode(p); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const m = /^event: (\w+)\ndata: (.*)$/s.exec(buf.slice(0, i)); buf = buf.slice(i + 2); if (m) this.events.push([m[1], JSON.parse(m[2])]); } } } catch {}
    })();
    this.conn = (await this.wait('hello')).conn;
  }
  async wait(type) { for (let i = 0; i < 100; i++) { const e = this.events.findLast(e => e[0] === type); if (e) return e[1]; await new Promise(r => setTimeout(r, 20)); } throw new Error('no ' + type); }
  async state() { return (await (await fetch(`${base}/api/me`, { headers: { cookie: this.cookie } })).json()).state; }
}

test('nothing is visible without acceptance, permission and live sharing', async () => {
  const ana = await new Person().join('Ana', 'ana@example.com'), ben = await new Person().join('Ben', 'ben@example.com'), eve = await new Person().join('Eve', 'eve@example.com');
  await Promise.all([ana.open(), ben.open(), eve.open()]);

  assert.equal((await ana.post('request', { email: ben.email })).status, 200);
  const link = (await ana.state()).outgoing[0];
  assert.equal(link.name, null, 'name stays hidden until accepted');
  assert.equal((await ana.post('watch', { link: link.id, conn: ana.conn })).status, 403);
  assert.equal((await ana.post('accept', { link: link.id, perms: { camera: true } })).status, 404, 'the asker cannot accept for the other person');
  assert.equal((await eve.post('accept', { link: link.id, perms: { camera: true } })).status, 404);

  assert.equal((await ben.post('accept', { link: link.id, perms: { location: true } })).status, 200);
  assert.equal((await ana.post('watch', { link: link.id, conn: ana.conn })).status, 409, 'not live yet');

  await ben.post('start', { conn: ben.conn, kinds: { camera: true } });
  assert.equal((await ana.post('watch', { link: link.id, conn: ana.conn })).status, 409, 'camera was not allowed');
  await ben.post('start', { conn: ben.conn, kinds: { camera: true, location: true } });
  assert.deepEqual((await ana.post('watch', { link: link.id, conn: ana.conn })).kinds, ['location']);
  assert.equal((await ben.state()).incoming[0].watching, true, 'the sharer sees who is watching');
  assert.equal((await eve.post('watch', { link: link.id, conn: eve.conn })).status, 404);
  assert.equal((await eve.post('signal', { conn: eve.conn, to: ben.conn, desc: { type: 'offer', sdp: 'x' } })).status, 403);
  assert.equal((await eve.post('watch', { link: link.id, conn: ana.conn })).status, 409, 'cannot borrow a connection');

  await ben.post('location', { lat: 12.345678, lng: 65.4321, acc: 9 });
  assert.equal((await ana.wait('location')).lat, 12.345678);
  assert.equal(eve.events.some(e => e[0] === 'location'), false);
  assert.equal(readFileSync(path.join(dir, 'db.json'), 'utf8').includes('12.345678'), false, 'live location is not saved');

  await ben.post('perms', { link: link.id, perms: { camera: true } });
  await ana.wait('ended');
  assert.equal((await ben.state()).incoming[0].watching, false);
  ana.events = [];
  await ben.post('location', { lat: 1, lng: 2 });
  await new Promise(r => setTimeout(r, 80));
  assert.equal(ana.events.some(e => e[0] === 'location'), false, 'withdrawn permission stops at once');

  await ana.post('watch', { link: link.id, conn: ana.conn });
  ana.events = [];
  ben.abort.abort();
  await ana.wait('ended');
  assert.deepEqual((await ana.state()).outgoing[0].live, [], 'closing the page stops sharing');

  assert.equal((await ben.post('sos', { loc: { lat: 3, lng: 4 } })).count, 1);
  let alert = (await ana.state()).alerts[0];
  assert.equal(alert.loc, null, 'SOS respects the location permission');
  assert.equal((await eve.state()).alerts.length, 0);
  await ben.post('safe');
  assert.ok((await ana.state()).alerts[0].safe);

  await ben.post('remove', { link: link.id });
  assert.equal((await ana.state()).outgoing.length, 0);
  for (const p of [ana, eve]) p.abort.abort();
});

test('a no is respected, and sign-in is guarded', async () => {
  const a = await new Person().join('Cy', 'cy@example.com'), b = await new Person().join('Di', 'di@example.com');
  await a.post('request', { email: b.email });
  const id = (await a.state()).outgoing[0].id;
  await b.post('decline', { link: id });
  assert.equal((await a.post('remove', { link: id })).status, 409);
  assert.equal((await a.post('request', { email: b.email })).status, 429);
  assert.equal((await a.post('sos')).status, 409);

  const x = new Person();
  assert.equal((await x.post('code', { email: 'not-an-email' })).status, 400);
  assert.equal((await new Person().join('Lo', 'LO@Example.com')).email, 'LO@Example.com', 'an email signs in');
  assert.equal((await x.post('request', { email: b.email })).status, 401);
  const { testCode } = await x.post('code', { email: b.email }), wrong = testCode === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await x.post('verify', { email: b.email, code: wrong })).status, 400);
  assert.equal((await x.post('verify', { email: b.email, code: testCode })).status, 429);
  assert.equal((await a.post('stop', {}, { origin: 'https://evil.example' })).status, 403);

  await b.post('deleteAccount', { email: b.email });
  assert.equal(await b.state(), null);
});
