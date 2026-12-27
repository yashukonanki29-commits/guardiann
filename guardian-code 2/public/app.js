const $ = id => document.getElementById(id);
const LABEL = { camera: 'Camera', mic: 'Microphone', location: 'Location' };
const KINDS = Object.keys(LABEL);
let state = null, ice = [], conn = null, events = null;

// Builds elements with text only, so names typed by other people can never run as code.
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k in e ? (e[k] = v) : e.setAttribute(k, v);
  e.append(...kids.flat().filter(k => k != null && k !== false));
  return e;
}
const time = t => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const list = ks => new Intl.ListFormat('en').format(ks.map(k => LABEL[k].toLowerCase()));
const cap = s => s[0].toUpperCase() + s.slice(1);

async function api(act, data = {}) {
  let r;
  try { r = await fetch('/api/' + act, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }); }
  catch { throw new Error('No connection. Check your internet and try again.'); }
  const b = await r.json().catch(() => ({}));
  if (r.status === 401) location.reload();
  if (!r.ok) throw new Error(b.error || 'Something went wrong. Try again.');
  return b;
}
let msgTimer;
function say(text) { $('msg').textContent = text; $('msg').hidden = !text; clearTimeout(msgTimer); msgTimer = setTimeout(() => ($('msg').hidden = true), 8000); }
const run = fn => async e => { const b = e?.currentTarget; if (b) b.disabled = true; try { await fn(); } catch (x) { say(x.message); } finally { if (b) b.disabled = false; } };
function onForm(id, fn) {
  $(id).addEventListener('submit', async e => {
    e.preventDefault();
    const err = $(id).querySelector('.error'), btns = $(id).querySelectorAll('button');
    err.textContent = ''; btns.forEach(b => (b.disabled = true));
    try { await fn(); } catch (x) { err.textContent = x.message; } finally { btns.forEach(b => (b.disabled = false)); }
  });
}

/* ---------- sign in ---------- */
let step = 1;
function setStep(n) { step = n; $('step1').hidden = n !== 1; $('step2').hidden = n !== 2; $('code').required = n === 2; $('namebox').hidden = true; $('name').required = false; $('code').value = ''; }
onForm('login', async () => {
  if (step === 1) {
    const r = await api('code', { email: $('email').value });
    setStep(2);
    $('testcode').hidden = !r.testCode;
    if (r.testCode) $('testcode').replaceChildren('Test mode, no email was sent. Your code is ', h('strong', {}, r.testCode));
    $('code').focus();
  } else {
    const r = await api('verify', { email: $('email').value, code: $('code').value, name: $('name').value });
    if (r.needName) { $('namebox').hidden = false; $('name').required = true; $('name').focus(); } else await boot();
  }
});
$('back').onclick = () => setStep(1);
$('signout').onclick = run(async () => { stopLocal(); await api('signout'); location.reload(); });
onForm('del', async () => { await api('deleteAccount', { email: $('delemail').value }); location.reload(); });
onForm('add', async () => { await api('request', { email: $('addemail').value }); $('addemail').value = ''; say('Request sent. They’ll see it when they open Guardian with that email.'); });

/* ---------- drawing the page ---------- */
const drawn = {};
function draw(id, data, make) { // redraw only what changed, so half-ticked boxes stay as they are
  const key = JSON.stringify(data);
  if (drawn[id] === key) return;
  drawn[id] = key;
  $(id).replaceChildren(...make());
}
const btn = (text, fn, cls = '') => h('button', { className: 'btn ' + cls, type: 'button', onclick: run(fn) }, text);
const mapLink = l => h('a', { href: `https://www.openstreetmap.org/?mlat=${l.lat}&mlon=${l.lng}#map=16/${l.lat}/${l.lng}`, target: '_blank', rel: 'noopener noreferrer' }, 'Open on a map');
function confirmBtn(text, sure, fn) {
  const b = btn(text, async () => { if (b.dataset.sure) return fn(); b.dataset.sure = 1; b.textContent = sure; setTimeout(() => { delete b.dataset.sure; b.textContent = text; }, 4000); }, 'red');
  return b;
}
function boxes(perms, onchange) {
  const el = h('div', { className: 'checks' }, KINDS.map(k => h('label', { className: 'check' }, h('input', { type: 'checkbox', checked: perms[k], value: k, onchange: onchange || null }), LABEL[k])));
  el.read = () => Object.fromEntries([...el.querySelectorAll('input')].map(i => [i.value, i.checked]));
  return el;
}
function incoming(l) {
  if (l.status === 'pending') {
    const b = boxes({});
    return h('div', { className: 'ask' }, h('h3', {}, `${l.name} wants to see your phone`), h('p', {}, `${l.email}. Only say yes if you know this person. Choose what they may see:`), b,
      h('div', { className: 'btns' }, btn('Allow', () => api('accept', { link: l.id, perms: b.read() }), 'main'), btn('No thanks', () => api('decline', { link: l.id }))));
  }
  const b = boxes(l.perms, run(() => api('perms', { link: l.id, perms: b.read() })));
  return h('div', { className: 'person' },
    h('h3', {}, l.name), h('p', { className: 'soft small' }, l.email),
    l.watching && h('p', { className: 'live' }, 'Watching you now'),
    l.check && !l.check.ok && h('div', { className: 'ask' }, h('h3', {}, `${l.name} asks: are you OK?`), h('div', { className: 'btns' }, btn('I’m OK', () => api('ok', { link: l.id }), 'main'))),
    b,
    l.views.length ? h('p', { className: 'soft small' }, 'Watched: ' + l.views.map(v => time(v.at)).join('; ')) : h('p', { className: 'soft small' }, 'Hasn’t watched yet'),
    h('div', { className: 'btns' }, confirmBtn('Remove', 'Tap again to remove', () => api('remove', { link: l.id }))));
}
function outgoing(l) {
  const remove = (t, s) => confirmBtn(t, s, () => api('remove', { link: l.id }));
  if (l.status !== 'active') return h('div', { className: 'person' }, h('h3', {}, l.email),
    h('p', { className: 'soft' }, l.status === 'pending' ? 'Waiting for them to register and say yes' : 'They said no'),
    h('div', { className: 'btns' }, l.status === 'pending' ? remove('Cancel request', 'Tap again to cancel') : btn('Clear', () => api('remove', { link: l.id }))));
  const allowed = KINDS.filter(k => l.perms[k]);
  return h('div', { className: 'person' }, h('h3', {}, l.name), h('p', { className: 'soft small' }, l.email),
    l.live.length ? h('p', { className: 'live' }, `Sharing ${list(l.live)} now`) : h('p', { className: 'soft' }, allowed.length ? `Not sharing right now. You’re allowed to see ${list(allowed)}.` : 'Not sharing anything with you.'),
    l.check && (l.check.ok ? h('p', { className: 'good' }, `Said “I’m OK” on ${time(l.check.ok)}`) : h('p', { className: 'soft' }, `You asked if they’re OK on ${time(l.check.at)}. No answer yet.`)),
    h('div', { className: 'btns' }, l.live.length > 0 && btn('Watch', () => watch(l), 'main'), btn('Ask “are you OK?”', () => api('check', { link: l.id })), remove('Remove', 'Tap again to remove')));
}
function render() {
  $('welcome').hidden = !!state; $('home').hidden = !state; $('signout').hidden = !state;
  if (!state) return;
  $('who').textContent = state.me.name;
  const empty = t => [h('p', { className: 'soft', style: 'margin-top:10px' }, t)];
  draw('incoming', state.incoming, () => state.incoming.length ? state.incoming.map(incoming) : empty('Nobody yet. When someone asks to see your phone, the request shows here.'));
  draw('outgoing', state.outgoing, () => state.outgoing.length ? state.outgoing.map(outgoing) : empty('Nobody yet. Enter their email above. They get to say yes or no.'));
  draw('alerts', [state.alerts, state.sos], () => [
    state.sos && h('div', { className: 'alert' }, h('h2', {}, 'Your SOS is on'), h('p', {}, 'The people connected to you can see it on their Guardian page.'), h('div', { className: 'btns' }, btn('I’m safe now', () => api('safe'), 'main'))),
    ...state.alerts.map(a => h('div', { className: 'alert' + (a.safe ? ' safe' : ''), role: 'alert' },
      h('h2', {}, a.safe ? `${a.name} is safe now` : `SOS from ${a.name}`),
      h('p', {}, a.safe ? `Marked safe on ${time(a.safe)}.` : `Sent ${time(a.at)}. Reach them at `, !a.safe && h('a', { href: 'mailto:' + a.email }, a.email)),
      a.loc && h('p', {}, mapLink(a.loc)),
      h('div', { className: 'btns' }, btn('Dismiss', () => api('dismiss', { alert: a.id })))))
  ].filter(Boolean));
  $('golive').hidden = !!mine;
  $('livebar').hidden = !mine;
  if (mine) {
    $('livetext').textContent = `You’re sharing your ${list(KINDS.filter(k => mine.kinds[k]))}`;
    const w = state.incoming.filter(l => l.watching).map(l => l.name);
    $('livewho').textContent = w.length ? `Watching now: ${w.join(', ')}` : 'Nobody is watching';
  }
}

/* ---------- sharing my phone ---------- */
let mine = null; // {kinds, stream, peers: Map, geo, facing}
const mediaError = e => e.name === 'NotAllowedError' ? 'Your browser blocked the camera or microphone. Allow it in the browser’s site settings, then try again.'
  : e.name === 'NotFoundError' ? 'No camera or microphone was found on this device.' : e.name === 'NotReadableError' ? 'Another app is using the camera or microphone.' : e.message;
const video = facing => ({ facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } });

$('golive').onclick = () => { $('liveform').querySelector('.error').textContent = ''; $('livedlg').showModal(); };
$('livecancel').onclick = () => $('livedlg').close();
onForm('liveform', async () => {
  const kinds = Object.fromEntries(KINDS.map(k => [k, $('k-' + k).checked]));
  if (!KINDS.some(k => kinds[k])) throw new Error('Choose at least one thing to share.');
  let stream = null;
  if (kinds.camera || kinds.mic) {
    if (!navigator.mediaDevices) throw new Error('The camera works only on a secure (https) address.');
    try { stream = await navigator.mediaDevices.getUserMedia({ video: kinds.camera && video('user'), audio: kinds.mic }); } catch (e) { throw new Error(mediaError(e)); }
  }
  const s = { kinds, stream, peers: new Map(), geo: null, facing: 'user' };
  mine = s;
  try { await api('start', { conn, kinds }); } catch (e) { stopLocal(); throw e; }
  if (mine !== s) return;
  stream?.getTracks().forEach(t => (t.onended = () => { if (mine === s) stopSharing(); }));
  $('self').srcObject = stream; $('self').hidden = $('flip').hidden = !kinds.camera;
  if (kinds.location) startLocation(s);
  $('livedlg').close();
  render();
});
function startLocation(s) {
  let last = 0;
  s.geo = navigator.geolocation?.watchPosition(p => {
    if (mine !== s || Date.now() - last < 4000) return;
    last = Date.now();
    api('location', { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }).catch(() => {});
  }, e => say(e.code === 1 ? 'Your browser blocked location, so it isn’t being shared. Allow it in the browser’s site settings.' : 'Your location can’t be found right now.'), { enableHighAccuracy: true, maximumAge: 5000 });
}
function stopLocal() {
  const s = mine;
  if (!s) return;
  mine = null;
  s.stream?.getTracks().forEach(t => { t.onended = null; t.stop(); });
  s.peers.forEach(p => p.close());
  if (s.geo != null) navigator.geolocation.clearWatch(s.geo);
  $('self').srcObject = null;
  render();
}
async function stopSharing() { stopLocal(); await api('stop').catch(e => say(e.message)); }
$('stop').onclick = stopSharing;
$('flip').onclick = run(async () => {
  const s = mine, old = s?.stream.getVideoTracks()[0];
  if (!old) return;
  const next = s.facing === 'user' ? 'environment' : 'user';
  old.onended = null; old.stop(); // phones can't open both cameras at once
  let fresh;
  try { fresh = (await navigator.mediaDevices.getUserMedia({ video: video(next) })).getVideoTracks()[0]; } catch (e) { await stopSharing(); throw new Error(mediaError(e)); }
  if (mine !== s) return fresh.stop();
  s.facing = next;
  fresh.onended = () => { if (mine === s) stopSharing(); };
  s.stream.removeTrack(old); s.stream.addTrack(fresh);
  for (const p of s.peers.values()) for (const snd of p.getSenders()) if (snd.track === old) await snd.replaceTrack(fresh);
});

const gathered = p => new Promise(r => { const done = () => p.iceGatheringState === 'complete' && r(); p.onicegatheringstatechange = done; done(); setTimeout(r, 3000); });
async function serve({ conn: to, perms }) { // someone allowed has started watching: send only what they may see
  if (!mine?.stream) return;
  const tracks = mine.stream.getTracks().filter(t => perms[t.kind === 'video' ? 'camera' : 'mic']);
  if (!tracks.length) return;
  const p = new RTCPeerConnection({ iceServers: ice });
  mine.peers.set(to, p);
  tracks.forEach(t => p.addTrack(t, mine.stream));
  await p.setLocalDescription(await p.createOffer());
  await gathered(p);
  await api('signal', { conn, to, desc: p.localDescription });
}

/* ---------- watching someone ---------- */
let seeing = null; // {link, peer}
async function watch(l) {
  closeView();
  const v = (seeing = { link: l.id, peer: null });
  $('vname').textContent = l.name; $('viewer').hidden = false; $('vloc').textContent = '';
  $('vstatus').textContent = 'Connecting…'; $('unmute').hidden = true; $('remote').muted = true;
  try {
    const r = await api('watch', { conn, link: l.id });
    if (seeing !== v) return;
    v.kinds = r.kinds;
    $('vstage').hidden = !r.kinds.includes('camera') && !r.kinds.includes('mic');
    if (r.kinds.includes('location')) showLocation(r.loc);
    $('viewer').scrollIntoView({ block: 'start' });
  } catch (e) { closeView(); throw e; }
}
async function answer(m) {
  const v = seeing;
  if (!v) return;
  const p = (v.peer = new RTCPeerConnection({ iceServers: ice }));
  p.ontrack = e => {
    $('remote').srcObject = e.streams[0];
    if (e.track.kind === 'audio') $('unmute').hidden = false;
  };
  p.onconnectionstatechange = () => {
    if (seeing !== v) return;
    if (p.connectionState === 'connected') $('vstatus').textContent = v.kinds?.includes('camera') === false ? 'Sound only' : '';
    if (p.connectionState === 'disconnected') $('vstatus').textContent = 'Weak connection…';
    if (p.connectionState === 'failed') $('vstatus').textContent = 'The live picture couldn’t connect. Close it and try again.';
  };
  await p.setRemoteDescription(m.desc);
  await p.setLocalDescription(await p.createAnswer());
  await gathered(p);
  await api('signal', { conn, to: m.from, desc: p.localDescription });
}
function showLocation(l) {
  if (!l) { $('vloc').textContent = 'Waiting for their location…'; return; }
  $('vloc').replaceChildren(`Location at ${new Date(l.at).toLocaleTimeString()}: ${l.lat.toFixed(5)}, ${l.lng.toFixed(5)}${l.acc ? `, within about ${l.acc} m` : ''}. `, mapLink(l));
}
function closeView() { seeing?.peer?.close(); seeing = null; $('remote').srcObject = null; $('viewer').hidden = true; }
$('vclose').onclick = () => { closeView(); api('unwatch', { conn }).catch(() => {}); };
$('unmute').onclick = () => { $('remote').muted = !$('remote').muted; $('unmute').textContent = $('remote').muted ? 'Turn sound on' : 'Turn sound off'; };

/* ---------- SOS ---------- */
$('sos').onclick = () => { $('sosdlg').querySelector('.error').textContent = ''; $('sosdlg').showModal(); };
$('sosno').onclick = () => $('sosdlg').close();
$('sosyes').onclick = async () => {
  $('sosyes').disabled = true;
  try {
    // Don't hold the alert up for long if the phone can't find its location.
    const loc = await new Promise(r => { setTimeout(r, 4000, null); navigator.geolocation ? navigator.geolocation.getCurrentPosition(p => r({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }), () => r(null), { timeout: 3500, maximumAge: 60000 }) : r(null); });
    const r = await api('sos', { loc });
    $('sosdlg').close();
    say(`SOS sent to ${r.count} ${r.count === 1 ? 'person' : 'people'}${loc ? '' : ', without your location'}.`);
  } catch (e) { $('sosdlg').querySelector('.error').textContent = e.message; } finally { $('sosyes').disabled = false; }
};

/* ---------- live connection to the server ---------- */
function listen() {
  events = new EventSource('/api/events');
  const on = (t, fn) => events.addEventListener(t, e => Promise.resolve(fn(JSON.parse(e.data))).catch(x => say(x.message)));
  on('hello', async m => {
    conn = m.conn; $('offline').hidden = true;
    if (seeing) { closeView(); say('The connection dropped. Tap Watch to continue.'); }
    if (mine) { mine.peers.forEach(p => p.close()); mine.peers.clear(); await api('start', { conn, kinds: mine.kinds }).catch(e => { stopLocal(); throw e; }); }
  });
  on('state', s => { state = s; render(); });
  on('watch', serve);
  on('unwatch', m => { mine?.peers.get(m.conn)?.close(); mine?.peers.delete(m.conn); });
  on('signal', async m => { if (m.desc.type === 'offer') await answer(m); else await mine?.peers.get(m.from)?.setRemoteDescription(m.desc); });
  on('location', showLocation);
  on('ended', m => { if (seeing?.link === m.link && m.reason) { closeView(); say(m.reason); } });
  events.onerror = () => { $('offline').hidden = false; if (events.readyState === EventSource.CLOSED) setTimeout(boot, 3000); };
}
async function boot() {
  try {
    const r = await (await fetch('/api/me')).json();
    ice = r.ice; state = r.state;
    if (!state) stopLocal();
    render();
    events?.close();
    if (state) listen();
  } catch { $('offline').hidden = false; setTimeout(boot, 3000); }
}
boot();
