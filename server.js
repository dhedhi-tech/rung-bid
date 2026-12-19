// Patta Party online server: serves the game page and runs every table.
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { Table } = require('./game');
const A = require('./accounts');
const S = require('./stats');
const P = require('./play');
const R = require('./reports');
const F = require('./friends');
const RP = require('./replays');
const PUSH = require('./push');
// Signed-in players who are online right now: profile id -> Map(socket id -> socket)
const online = new Map();
const goOnline = (id, socket) => { if (!online.has(id)) online.set(id, new Map()); online.get(id).set(socket.id, socket); };
const goOffline = (id, socket) => { const m = online.get(id); if (m) { m.delete(socket.id); if (!m.size) online.delete(id); } };
const emitTo = (id, ev, data) => { const m = online.get(id); if (m) for (const sk of m.values()) sk.emit(ev, data); };
const pidAuth = new Map(); // player id -> { profile } for signed-in players

const app = express();
const server = http.createServer(app);
const io = new Server(server, { pingInterval: 10000, pingTimeout: 20000 });

// Always serve the newest version: the page is never cached, and scripts get a version tag that changes on every deploy
const fs = require('fs');
const VERSION = Date.now().toString(36);
const indexHtml = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8')
  .replace('src="/app.js"', `src="/app.js?v=${VERSION}"`).replace('src="/tutorial.js"', `src="/tutorial.js?v=${VERSION}"`);
const sendIndex = (_req, res) => { res.set('Cache-Control', 'no-cache, no-store, must-revalidate'); res.type('html').send(indexHtml); };
app.get(['/', '/index.html'], sendIndex);
// Android App Links: lets www.pattaparty.com links open the Patta Party app. Fingerprints are public certificate hashes:
// the upload key, plus the Play app signing key (Play Console > Test and release > App integrity), or set APP_SHA256 on Render.
const APP_CERTS = ['2F:FE:EE:66:1B:60:B2:4D:79:FE:AA:91:2C:96:83:32:36:C4:38:B0:53:3F:ED:72:34:E8:92:33:F1:AF:7C:E6', // Play app signing key
  '4C:B7:89:8A:6A:CE:2E:50:F6:D9:16:82:6F:48:E8:99:37:F6:F2:34:A1:AD:07:A3:EF:DC:4D:48:26:BA:1A:F1', // upload key
  ...String(process.env.APP_SHA256 || '').split(',').map(s => s.trim().toUpperCase()).filter(s => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(s))];
app.get('/.well-known/assetlinks.json', (_req, res) => res.json([{ relation: ['delegate_permission/common.handle_all_urls'],
  target: { namespace: 'android_app', package_name: 'com.dhedhitech.pattaparty', sha256_cert_fingerprints: APP_CERTS } }]));
// Character picture with the team colour as background (table seats): /avatars/3-a.svg (orange) or /avatars/3-b.svg (blue)
const TEAM_BG = { a: '#F4A93A', b: '#6CC4D8' }, teamAvCache = {};
app.get(/^\/avatars\/(\d+)-(a|b)\.svg$/, (req, res) => {
  const key = req.params[0] + '-' + req.params[1];
  if (!teamAvCache[key]) {
    const file = path.join(__dirname, 'public', 'avatars', (+req.params[0]) + '.svg');
    if (!fs.existsSync(file)) return res.sendStatus(404);
    teamAvCache[key] = fs.readFileSync(file, 'utf8').replace(/(<rect width="120" height="120" fill=")#[0-9A-Fa-f]{6}"/, `$1${TEAM_BG[req.params[1]]}"`);
  }
  res.type('image/svg+xml').set('Cache-Control', 'public, max-age=86400').send(teamAvCache[key]);
});
app.use(express.static(path.join(__dirname, 'public'), {
  extensions: ['html'], index: false,
  setHeaders: (res, file) => { if (/\.(js|css)$/.test(file)) res.set('Cache-Control', 'no-cache'); },
}));
// Privacy policy and terms pages (CONTACT_EMAIL on Render sets the contact address shown)
const legalShell = fs.readFileSync(path.join(__dirname, 'legal', 'page.html'), 'utf8');
const contactHtml = () => { const e = (process.env.CONTACT_EMAIL || '').replace(/[<>"']/g, ''); return e ? `<a href="mailto:${e}">${e}</a>` : 'the support email shown on the Google sign-in screen'; };
for (const [route, file, title] of [['/privacy', 'privacy.html', 'Privacy Policy'], ['/terms', 'terms.html', 'Terms of Use']]) {
  const body = fs.readFileSync(path.join(__dirname, 'legal', file), 'utf8');
  app.get(route, (_req, res) => res.type('html').send(legalShell.replace('{{TITLE}}', title).replace('{{BODY}}', body.split('{{CONTACT}}').join(contactHtml()))));
}
// Uploaded profile pictures
app.get('/pic/:id', async (req, res) => {
  const d = await A.picData(String(req.params.id));
  if (!d) return res.status(404).end();
  const m = /^data:(image\/jpeg);base64,(.+)$/.exec(d); if (!m) return res.status(404).end();
  res.set('Cache-Control', req.query.v ? 'public, max-age=604800, immutable' : 'public, max-age=3600'); res.type(m[1]).send(Buffer.from(m[2], 'base64'));
});
// Hand replay data (replay.html plays it back)
app.get('/replay/data/:id', async (req, res) => {
  const d = await RP.get(String(req.params.id));
  if (!d) return res.status(404).json({ error: 'not found' });
  res.set('Cache-Control', 'private, max-age=3600').json(d);
});
app.get('/config', (_req, res) => { res.set('Cache-Control', 'no-cache'); res.json(A.config()); });
// playing = games running with a real player connected and seated. Checked before every deploy (a deploy ends running games).
// Games with a connected real player. Logged (at most once a minute) so the deploy check can read it from Render's logs:
// the site can't be fetched reliably from Claude's tools (an old cached /health was returned on Nov 23 2026)
const playingNow = () => [...tables.values()].filter(t => t.phase === 'game' && [...t.players.values()].some(p => p.connected && p.seat != null && !(t.seats[p.seat] || {}).bot)).length;
let liveLogAt = 0;
// Share video diagnostics (Nov 30 2026): the replay page reports each step so a stuck recording shows in Render logs as [rpvid]
const rpLogHits = new Map();
app.post('/rp-log', express.json({ limit: '2kb' }), (req, res) => {
  const ip = req.ip || '?', n = (rpLogHits.get(ip) || 0) + 1; rpLogHits.set(ip, n); if (rpLogHits.size > 500) rpLogHits.clear();
  if (n <= 40) console.log('[rpvid]', String((req.body && req.body.m) || '').replace(/[^\w .:=,/()-]/g, '').slice(0, 200), '|', String(req.get('user-agent') || '').slice(-60));
  res.sendStatus(204);
});
app.get('/health', (_req, res) => {
  const playing = playingNow();
  if (Date.now() - liveLogAt > 60e3) { liveLogAt = Date.now(); console.log(`[live] tables=${tables.size} playing=${playing}`); }
  res.set('Cache-Control', 'no-store').json({ ok: true, tables: tables.size, playing });
});
// Shared win / sweep links (Nov 21 2026): one link for everyone. With the app installed, Android opens it in the app
// (App Links cover every path on www.pattaparty.com); otherwise Android phones go to the Play Store, everything else to the website.
app.get('/get', (req, res) => {
  const ua = String(req.headers['user-agent'] || ''), ref = String(req.query.ref || 'share').replace(/[^a-z_]/gi, '').slice(0, 30) || 'share';
  if (/PattaPartyApp/.test(ua)) return res.redirect(302, '/');
  if (/Android/i.test(ua)) return res.redirect(302, 'https://play.google.com/store/apps/details?id=com.dhedhitech.pattaparty&referrer=' + encodeURIComponent('utm_source=' + ref));
  res.redirect(302, '/?ref=' + ref);
});

const tables = new Map();

// Voice chat connection helpers. STUN works for most home wifi; a TURN server (set on Render as
// TURN_URL, TURN_USER, TURN_PASS) relays audio for mobile networks that block direct connections.
const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
if (process.env.TURN_URL) ICE.push({ urls: process.env.TURN_URL.split(',').map(s => s.trim()), username: process.env.TURN_USER || '', credential: process.env.TURN_PASS || '' });

// Cloudflare relay: set CF_TURN_KEY_ID and CF_TURN_API_TOKEN on Render. Short-lived logins are fetched and refreshed here.
let cfIce = null, cfAt = 0;
async function iceServers() {
  const id = process.env.CF_TURN_KEY_ID, token = process.env.CF_TURN_API_TOKEN;
  if (!id || !token) return ICE;
  if (cfIce && Date.now() - cfAt < 6 * 60 * 60 * 1000) return cfIce;
  try {
    const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${id}/credentials/generate-ice-servers`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ ttl: 86400 }),
    });
    if (!r.ok) throw new Error('Cloudflare TURN ' + r.status);
    const j = await r.json();
    const list = (j.iceServers ? [].concat(j.iceServers) : []).map(sv => ({ ...sv, urls: [].concat(sv.urls).filter(u => !/:53(\?|$)/.test(u)) })).filter(sv => sv.urls.length);
    if (!list.length) throw new Error('Cloudflare TURN: empty list');
    cfIce = [...ICE, ...list]; cfAt = Date.now();
    return cfIce;
  } catch (e) { console.error('TURN credentials failed:', e.message); return ICE; }
}
app.get('/voice-check', async (_req, res) => {
  const list = await iceServers();
  res.json({ relay: list.some(sv => [].concat(sv.urls).some(u => /^turns?:/.test(u))) });
});
const MAX_VOICE = 8;
// Sticker ids come from public/stickers/stickers.json (add a sticker there and its SVG file in the same folder)
const STK = require('./sticker-store');
STK.load();
app.get('/stickers/list', async (_req, res) => { await STK.load(); res.set('Cache-Control', 'no-cache'); res.json({ list: STK.list() }); });
app.get('/sticker-img/:id', (req, res) => {
  const img = STK.image(String(req.params.id)); if (!img) return res.status(404).end();
  // Pictures only: block any script inside an uploaded SVG
  res.set('Content-Security-Policy', "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:");
  res.set('Cache-Control', 'public, max-age=604800, immutable'); res.type(img.type).send(img.buf);
});
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode() {
  let c;
  do { c = Array.from({ length: 5 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join(''); } while (tables.has(c));
  return c;
}
const cleanName = s => String(s || '').replace(/[<>{}&"'`]/g, '').trim().slice(0, 14) || 'Player';
const cleanPid = s => String(s || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);

// XP, coins and level badges for signed-in players
function tableInfo(t) {
  const humans = t.seats.filter(s => !s.bot && s.pid);
  return { code: t.code, n: t.n, joker: t.joker, khul: !!t.khul, lim: t.limit, humans: humans.length, signed: humans.filter(s => pidAuth.has(s.pid)).length };
}
// Guests: XP and coins they would have got are kept for a while, so signing in mid-game still saves this game's progress
const guestPending = new Map(); // pid -> { xp, coins, stats, at }
const GUEST_KEEP_MS = 3 * 3600 * 1000;
function guestGain(t, pid, g) {
  if (!(A.enabled || A.DEV)) return;
  const old = guestPending.get(pid), p = old && Date.now() - old.at < GUEST_KEEP_MS ? old : { xp: 0, coins: 0, stats: {} };
  p.xp += g.xp; p.coins += g.coins; p.at = Date.now();
  for (const [k, v] of Object.entries(g.stats)) p.stats[k] = (p.stats[k] || 0) + v;
  guestPending.set(pid, p);
  if (guestPending.size > 20000) guestPending.delete(guestPending.keys().next().value);
  for (const { socket, pid: cp } of t.clients.values()) if (cp === pid) socket.emit('guestGain', { xp: g.xp, coins: g.coins, totalXp: p.xp, totalCoins: p.coins });
}
function takeGuestGain(pid, profile) {
  const p = guestPending.get(pid); guestPending.delete(pid);
  if (!p || Date.now() - p.at > GUEST_KEEP_MS || !(p.xp || p.coins)) return null;
  return A.award(profile, p.xp, p.coins, p.stats);
}
// Beginners: guests, or signed in with fewer than 5 finished games. Classic only (Joker locked), longer turn timer, no auto-away
// Skill stage (A.skillOf): 0 beginner, 1 Classic done, 2 Joker done. You move up by playing HANDS_UP hands, or by winning a game with the tutorial off.
// Guests: the phone keeps it (rb-skill) and tells us on connect and when it changes.
const guestSkill = new Map();
// Guests (not signed in) have a profile too, kept on their phone's player id (A.loadGuest, guest_profiles)
const pidGuest = new Map();
const profOf = p => { const a = pidAuth.get(p); return a ? a.profile : pidGuest.get(p) || null; };
const skillOf = p => { const a = pidAuth.get(p); return a ? A.skillOf(a.profile) : Math.max(guestSkill.get(p) || 0, pidGuest.has(p) ? A.skillOf(pidGuest.get(p)) : 0); };
const isBeginner = p => skillOf(p) < 1;
// Move a player up to stage `want` (never down) and tell their phone
function promote(t, pid, want) {
  const a = pidAuth.get(pid);
  if (want <= skillOf(pid)) return;
  if (a) A.setSkill(a.profile, want); else { guestSkill.set(pid, want); if (pidGuest.has(pid)) A.setSkill(pidGuest.get(pid), want); }
  for (const { socket, pid: cp } of t.clients.values()) if (cp === pid) socket.emit('skill', { skill: want, up: true });
}
// Winning a game with the tutorial off still levels you up at once
function levelUp(t, info) {
  for (const s of info.seats) {
    if (!s.pid || info.gameWinner !== s.seat % 2 || t.coachUsed) continue;
    promote(t, s.pid, t.joker ? 2 : 1);
  }
}
// Nov 26 2026 (manager): players with 40+ hands were stuck as beginners because they never won a full game.
// Now HANDS_UP hands played also level you up (tutorial on or off; manager, same day): any hands -> stage 1, Joker hands -> stage 2.
// Counts live in equipped.ch (all hands) and equipped.jh (Joker hands); old players start from all their hands so far.
const HANDS_UP = 5;
const guestHands = new Map(); // guests without a saved profile yet: pid -> { ch, jh }
// Hands played so far (for the new-player turn timer); unknown players count as new
function handsOf(pid) {
  const pr = profOf(pid), g = guestHands.get(pid);
  return Math.max(pr ? Math.max(pr.hands || 0, (pr.equipped && pr.equipped.ch) || 0) : 0, g ? g.ch : 0);
}
function countHand(t, pid) {
  const pr = profOf(pid);
  let c;
  if (pr) {
    const e = pr.equipped || {};
    c = { ch: Math.max((e.ch || 0) + 1, (pr.hands || 0) + 1), jh: (e.jh || 0) + (t.joker ? 1 : 0) };
    pr.equipped = { ...e, ch: c.ch, jh: c.jh }; // saved by the award that follows
  } else {
    c = guestHands.get(pid) || { ch: 0, jh: 0 };
    c.ch++; if (t.joker) c.jh++;
    guestHands.set(pid, c);
    if (guestHands.size > 20000) guestHands.delete(guestHands.keys().next().value);
  }
  const cur = skillOf(pid);
  if (cur < 1 && c.ch >= HANDS_UP) promote(t, pid, 1);
  else if (cur === 1 && c.jh >= HANDS_UP) promote(t, pid, 2);
}
// First games: only write when a try gets further than any earlier try (started 0, bid 1, trump 2, card 3, hands 4, finished 5)
// What a new player was looking at: last coach tip + the game step (and whether it was their turn)
function firstWhere(t) {
  const F = t.first, G = t.G, p = t.players.get(F.pid), P = t.pending;
  const step = t.phase !== 'game' ? t.phase : G ? `hand ${G.handNo}, ${G.phase}${G.phase === 'bid' ? ' round ' + G.round : ''}` : '';
  const turn = P && p && P.seat === p.seat ? `, their turn (${P.kind})` : '';
  return `${F.last ? 'tip: ' + F.last + ' · ' : ''}${step}${turn}`.slice(0, 120);
}
const FIRST_RANK = { started: 0, bid: 1, trump: 2, card: 3, hand: 4, finished: 5 };
const firstBest = new Map();
// Time actually spent inside first-game tries (seconds): earlier tries + the running one. The clock stops when they leave.
const firstSecs = new Map();
const firstPlay = t => { const F = t.first; return Math.round((firstSecs.get(F.pid) || 0) + (F.t0 ? (Date.now() - F.t0) / 1000 : 0)); };
const firstBank = t => { const F = t.first; if (F.t0) { firstSecs.set(F.pid, firstPlay(t)); F.t0 = null; } return firstSecs.get(F.pid) || 0; };
const tName = t => `${t.n}p ${t.joker ? 'Joker' : 'Classic'}${t.khul ? ' Khul' : ''}`;
function firstStep(pid, rank, hands, patch) {
  const b = firstBest.get(pid) || { rank: 0, hands: 0 };
  if (rank < b.rank || (rank === b.rank && hands <= b.hands && rank >= 4)) { S.firstGame(pid, { left_early: false, ...(patch.play_secs != null ? { play_secs: patch.play_secs } : {}) }); return; }
  firstBest.set(pid, { rank, hands });
  S.firstGame(pid, { ...patch, left_early: false, left_how: null });
}
// Closed testers = Google accounts made before Play production (Nov 14 2026): Kaka, bot table talk, Khul beta
// Auto-play (Dec 18 2026): phones that turned it off (sent on connect and when switched)
const autoOffPids = new Set();
function setAutoOff(pid, off) { if (off) { autoOffPids.add(pid); if (autoOffPids.size > 50000) autoOffPids.delete(autoOffPids.values().next().value); } else autoOffPids.delete(pid); }
const isTester = p => { const a = pidAuth.get(p); return !!(a && A.isTester(a.profile)); };
function wireProgress(t) {
  t.isBeginner = isBeginner;
  t.skillOf = skillOf; // Khul tables: experts only (game.js noKhul)
  t.handsOf = handsOf; // turn timer and away rule ease off as hands go up (game.js turnRule)
  t.autoOff = p => autoOffPids.has(p); // auto-play turned off by this player (Dec 18 2026)
  const realGame = () => t.seats.some(s => !s.bot && s.pid && !S.isTest(s.pid)); // tables with only Google test phones aren't logged
  t.onGameStart = () => { if (realGame()) S.logGame({ kind: 'start', ...tableInfo(t) }); };
  t.levelOf = p => { const pr = profOf(p); return pr ? A.levelOf(pr.xp) : null; };
  t.avOf = p => { const pr = profOf(p); return pr ? A.avOf(pr) : null; };
  t.idOf = p => { const a = pidAuth.get(p); return a ? a.profile.id : null; };
  // Closed testers (Nov 30 2026, manager: Kaka only sits with them for now) = Google accounts made before Play production (Nov 14 2026)
  t.isTester = isTester;
  t.onReplay = rec => { // hand replay (replays.js) + the game's entry in each player's "My last games"
    if (!realGame()) return null;
    const id = RP.save(rec, t.code), r = rec.res;
    try {
      RP.noteGame(t.gameId, { code: t.code, n: t.n, joker: t.joker, khul: !!t.khul, limit: t.limit, at: t.gameAt || Date.now(), score: r.score, over: r.over,
        hand: { h: rec.handNo, id, v: r.v, trump: r.trump, bidder: rec.seats[r.bidSeat] ? rec.seats[r.bidSeat].name : '', bs: r.bidSeat, kind: r.kind, winner: r.winner, pts: r.pts },
        people: t.seats.map((s, i) => (!s.bot && s.pid ? { pid: s.pid, uid: t.idOf(s.pid) || null, name: s.name, seat: i } : null)).filter(Boolean),
        seats: rec.seats.map(s => ({ name: s.name, bot: s.bot })) });
    } catch (e) { console.error('noteGame', e.message); }
    return id;
  };
  t.onGameDecided = () => { try { RP.gameOver(t.gameId); } catch (e) { console.error('decided', e.message); } }; // My last games: the game is over
  t.onHandEnd = info => {
    if (info.over && realGame()) S.logGame({ kind: 'finish', ...tableInfo(t), hands: t.G.handNo });
    if (info.over) try { levelUp(t, info); } catch (e) { console.error('skill', e); }
    if (t.first && !t.first.done) {
      const F = t.first, p = t.players.get(F.pid), seat = p && p.seat;
      F.rank = Math.max(F.rank, 4);
      const patch = { step: info.over ? 'finished' : 'hand', hands: t.G.handNo, tutorial: !!t.coachUsed, play_secs: firstPlay(t) };
      if (info.over) { F.done = true; patch.finished = true; patch.won = seat != null ? info.gameWinner === seat % 2 : null; patch.play_secs = firstBank(t); }
      firstStep(F.pid, info.over ? 5 : 4, t.G.handNo, patch);
    }
    for (const s of info.seats) {
      if (!s.pid) continue;
      // (skipped only while the first game itself is running; "Play again" on the same table counts again)
      if (!(t.first && t.first.pid === s.pid && !t.first.done && !info.over)) S.firstSeen(s.pid, info.over ? `finished a ${tName(t)} game, ${info.gameWinner === s.seat % 2 ? 'won' : 'lost'}` : `played hand ${t.G.handNo} (${tName(t)})`);
      if (!info.decided) try { countHand(t, s.pid); } catch (e) { console.error('skill hands', e); } // game decided early: the last hand wasn't played
      const a = pidAuth.get(s.pid);
      if (!a) {
        const gp = pidGuest.get(s.pid);
        if (!gp) { guestGain(t, s.pid, A.handGains(info, s.seat)); continue; }
        const g = A.handGains(info, s.seat), gain = A.award(gp, g.xp, g.coins, g.stats);
        for (const { socket, pid: cp } of t.clients.values()) if (cp === s.pid) socket.emit('profile', { profile: A.view(gp), gain });
        continue;
      }
      const g = A.handGains(info, s.seat);
      const gain = A.award(a.profile, g.xp, g.coins, g.stats);
      for (const { socket, pid: cp } of t.clients.values()) if (cp === s.pid) socket.emit('profile', { profile: A.view(a.profile), gain });
    }
  };
}

io.on('connection', socket => {
  let pid = cleanPid(socket.handshake.auth && socket.handshake.auth.pid);
  let name = cleanName(socket.handshake.auth && socket.handshake.auth.name);
  let table = null;
  if (!pid) { socket.emit('fatal', 'Missing player id'); socket.disconnect(true); return; }
  // Google's test phone (the app checks before connecting): kept out of every stat, only counted as a test phone
  if (socket.handshake.auth && socket.handshake.auth.test) { if (!S.isTest(pid)) { S.markTest(pid); S.sourceSeen(pid, { app: true, ref: 'utm_source=google-test', at: 0 }); } }
  S.playerSeen(pid, false, name);
  socket.data.app = !!(socket.handshake.auth && socket.handshake.auth.app); // opened in the Android app
  { const k = +(socket.handshake.auth && socket.handshake.auth.skill); if (k >= 0 && k <= 2) guestSkill.set(pid, Math.max(guestSkill.get(pid) || 0, k)); }
  if (socket.handshake.auth && 'autoOff' in socket.handshake.auth) setAutoOff(pid, !!socket.handshake.auth.autoOff);
  socket.on('autoPlay', (on, cb) => { setAutoOff(pid, !on); reply(cb, null, {}); });
  // The phone moved up (guest progress, or merging a guest's progress into a new sign-in)
  socket.on('skill', (k, cb) => {
    k = +k; if (!(k >= 0 && k <= 2)) return reply(cb, 'bad');
    const a = pidAuth.get(pid); if (a) A.setSkill(a.profile, k); else guestSkill.set(pid, Math.max(guestSkill.get(pid) || 0, k));
    reply(cb, null, { skill: skillOf(pid) });
  });
  if (socket.data.app) { S.appSeen(pid, null); PUSH.seen(pid); }
  S.firstSeen(pid, socket.data.app ? 'opened the app' : 'opened the website', name && name !== 'Player' ? { now_name: name } : null);
  // Push notifications: the app sends its Firebase token (after the player allows notifications)
  socket.on('pushToken', (t, cb) => {
    if (!socket.data.app || typeof t !== 'string' || t.length < 20 || t.length > 4096) return reply(cb, 'bad');
    PUSH.saveToken(pid, socket.data.uid || null, t); reply(cb, null, {});
  });
  // Install source (Play install referrer from the app, or ?ref= on the website), once per phone
  socket.on('source', (o, cb) => {
    if (!o || typeof o !== 'object') return reply(cb, 'bad');
    S.sourceSeen(pid, { app: !!o.app, ref: String(o.ref || '').slice(0, 300), at: +o.at || 0, fix: !!o.fix });
    reply(cb, null, {});
  });

  const reply = (cb, err, data) => { if (typeof cb === 'function') cb(err ? { error: err } : { ok: true, ...data }); };
  // First game: note how they left (Leave button, app closed / internet lost, another table) and the last tip or step on screen
  // First game: only count it as leaving (and stop the play clock) when no other connection of the same phone is still
  // at the table. After a network blip the app reconnects on a new connection before the server notices the old one is
  // dead; that old one closing later used to stop the clock and mark "left" while the player was still playing.
  const leave = (how) => { socket.data.tableCode = null; if (table) {
    const other = [...table.clients.entries()].some(([id, c]) => id !== socket.id && c.pid === pid);
    if (table.first && table.first.pid === pid && !table.first.done && !other) S.firstGame(pid, { left_early: true, left_how: how || null, last_seen: firstWhere(table), play_secs: firstBank(table) });
    table.removeClient(socket.id); socket.leave(table.code); table = null; } };
  // removeClient also drops this socket from voice chat and tells the others

  socket.on('create', (opts, cb) => {
    const n = [4, 6, 8].includes(opts && opts.n) ? opts.n : 4;
    if (tables.size > 500) return reply(cb, 'Server is busy. Try again in a minute.');
    const code = newCode();
    const guided = !!(opts && opts.guided);
    // Khul (beta, Dec 2026): 4 players, open or link-only like any table. Experts only (manager, Dec 16 2026): Joker unlocked (skill 2) to make one or sit at one
    const khul = !!(opts && opts.khul) && !guided && n === 4 && skillOf(pid) >= 2;
    const t = new Table(code, { n, khul, joker: !!(opts && opts.joker) && (skillOf(pid) >= 2 || (skillOf(pid) >= 1 && !(opts && opts.pub))), hostId: pid, limit: opts && Number(opts.limit), pub: !!(opts && opts.pub) && !guided, swap: !!(opts && opts.swap) && !guided, region: opts && ['pk', 'in', 'bd'].includes(opts.region) ? opts.region : 'pk' }, io);
    t.guided = guided;
    t.maker = { name: String(name || '').slice(0, 20), app: !!socket.data.app, signed: pidAuth.has(pid) }; // admin Tables now: who made it
    t.beginnerTable = isBeginner(pid); // made by a beginner: only these show in a beginner's Open tables list
    // A new player's very first game: record how far they get (admin "First games")
    if (opts && opts.first) {
      t.first = { pid, rank: 0, t0: Date.now() };
      const tries = Math.max(1, Math.min(99, +opts.first || 1));
      const base = { name: String(name || '').slice(0, 20), uid: ((pidAuth.get(pid) || {}).profile || {}).id || null, app: !!socket.data.app, code, tries, lim: t.limit || 0, tutorial: guided, left_early: false };
      // A new try keeps the furthest point any earlier try reached (and the first start time)
      if (tries > 1 && !firstBest.has(pid)) S.firstGet(pid).then(r => { if (r && !firstBest.has(pid)) firstBest.set(pid, { rank: FIRST_RANK[r.step] || 0, hands: r.hands || 0 }); if (r && !firstSecs.has(pid)) firstSecs.set(pid, r.play_secs || 0); });
      if (tries === 1) { firstBest.set(pid, { rank: 0, hands: 0 }); firstSecs.set(pid, 0); S.firstGame(pid, { ...base, started_at: new Date().toISOString(), step: 'started', hands: 0, finished: false, won: null }); }
      else S.firstGame(pid, base);
    } else S.firstSeen(pid, `made a ${tName(t)} table${t.pub ? ' (open)' : ''}`);
    wireProgress(t);
    tables.set(code, t);
    leave('made another table'); table = t; socket.data.tableCode = t.code; t.addClient(socket, pid, name);
    t.sit(pid, 0);
    reply(cb, null, { code });
  });

  socket.on('join', (code, cb, opts) => {
    if (typeof cb !== 'function' && typeof opts === 'function') [cb, opts] = [opts, cb];
    const t = tables.get(String(code || '').toUpperCase());
    if (!t) return reply(cb, 'This table has closed. Ask your friend for a new link, or create your own table.');
    const via = String((opts && opts.via) || 'link').slice(0, 20);
    if (!(table && table === t)) leave('joined another table (' + via + ')');
    // A new player who left their first game: note where they went next (link, open tables list, code…)
    if (firstBest.has(pid) && !(t.first && t.first.pid === pid)) S.firstGame(pid, { then_joined: `${t.n}p ${t.joker ? 'Joker' : 'Classic'}${t.khul ? ' Khul' : ''} via ${via}, ${t.phase === 'game' ? 'game running' : 'before start'}, ${((k) => k + (k === 1 ? ' person' : ' people'))([...t.players.values()].filter(p => p.seat != null && !p.bot).length)} seated` });
    if (t.first && t.first.pid === pid && !t.first.done && !t.first.t0) t.first.t0 = Date.now(); // back in their first game: clock runs again
    if (!(t.first && t.first.pid === pid)) S.firstSeen(pid, `joined a ${tName(t)} table via ${via}${t.phase === 'game' ? ', game running' : ''}`);
    table = t; socket.data.tableCode = t.code;
    // Already seated here from another phone or app? Same Google account: move the seat here. Same name: ask first.
    const acct = pidAuth.get(pid);
    const sameAcct = acct ? t.seats.findIndex(s => !s.bot && s.pid && s.pid !== pid && pidAuth.has(s.pid) && pidAuth.get(s.pid).profile.id === acct.profile.id) : -1;
    const lname = String(name).trim().toLowerCase();
    const sameName = t.seats.some(s => !s.bot && s.pid && s.pid !== pid && String(s.name).trim().toLowerCase() === lname) && !(t.players.get(pid) && t.players.get(pid).seat != null);
    // Beginners never just watch: they take the first empty seat (lobby or mid-game)
    const newbieSeat = isBeginner(pid) && sameAcct < 0 && !sameName;
    t.addClient(socket, pid, name, { noAutoSeat: sameAcct >= 0 || sameName || (!!(opts && opts.watch) && !newbieSeat) });
    if (sameAcct >= 0) t.takeOver(pid, sameAcct);
    // From Open tables during a game: take a free bot seat straight away
    if (((opts && opts.seat === 'auto') || newbieSeat) && t.phase === 'game') {
      const p = t.players.get(pid);
      if (p && p.seat == null) {
        const free = p.lastSeat != null && t.seats[p.lastSeat].bot && !t.lockedOut(pid, p.lastSeat) ? p.lastSeat : t.freeSeatFor(pid);
        if (free >= 0) t.sit(pid, free);
      }
    }
    reply(cb, null, { code: t.code });
  });
  // Open tables for the home screen: public tables with a free seat and real people still there
  socket.on('rooms', cb => {
    const list = [], newbie = isBeginner(pid);
    for (const t of tables.values()) {
      const mine = t.players.has(pid);
      if (mine && t.phase !== 'over') {
        const host = t.players.get(t.hostId);
        list.push({ code: t.code, host: host ? host.name : 'Player', n: t.n, joker: t.joker, khul: !!t.khul, limit: t.limit, free: t.seats.filter(s => s.bot).length,
          humans: t.seats.filter(s => !s.bot).length, playing: t.phase === 'game', hand: t.G ? t.G.handNo : 0, mine: true });
        continue;
      }
      if (!t.pub || t.phase === 'over' || !t.humansConnected()) continue;
      if (newbie && !t.beginnerTable) continue; // beginners only see beginner tables
      const free = t.seats.filter(s => s.bot).length;
      const host = t.players.get(t.hostId);
      const hs = t.seats.filter(s => !s.bot && s.pid);
      const lv = hs.map(s => { const a = pidAuth.get(s.pid); return a ? A.levelOf(a.profile.xp) : 1; });
      list.push({ code: t.code, host: host ? host.name : 'Player', n: t.n, joker: t.joker, khul: !!t.khul, limit: t.limit, free,
        beginners: !!t.beginnerTable, lvl: lv.length ? Math.max(...lv) : 1,
        names: t.seats.filter(s => !s.bot && s.pid !== t.hostId).map(s => s.name).slice(0, 3),
        humans: t.seats.filter(s => !s.bot).length, playing: t.phase === 'game', hand: t.G ? t.G.handNo : 0, mine: false });
    }
    list.sort((a, b) => (b.mine - a.mine) || (a.playing - b.playing) || (b.humans - a.humans));
    reply(cb, null, { list: list.slice(0, 20) });
  });

  socket.on('rename', (nm, cb) => {
    name = cleanName(nm);
    S.playerSeen(pid, !!socket.data.uid, name, socket.data.uid);
    S.firstSeen(pid, 'changed name to ' + name, { now_name: name });
    // Guest's saved profile takes the new name now (Dec 20 2026: "Smart boy" stayed "Guest 815" there, so the admin player card couldn't find him)
    { const g = pidGuest.get(pid); if (g && !pidAuth.has(pid) && name && name !== 'Player' && g.name !== name) { g.name = name.slice(0, 14); if (!g._unsaved) A.save(g); } }
    if (table) { const p = table.players.get(pid); if (p) { p.name = name; if (p.seat != null && !table.seats[p.seat].bot) table.seats[p.seat].name = name; } table.broadcast(); }
    reply(cb);
  });
  socket.on('claim', cb => {
    if (!table) return reply(cb, 'Not at a table');
    const k = table.sameNameSeat(pid); if (k < 0) return reply(cb, 'That seat is not free to take over');
    reply(cb, table.takeOver(pid, k));
  });
  socket.on('sit', (realSeat, cb) => { if (!table) return reply(cb, 'Not at a table'); reply(cb, table.sit(pid, realSeat)); });
  socket.on('away', (on, cb) => { if (!table) return reply(cb, 'Not at a table'); reply(cb, table.setAway(pid, !!on)); });
  socket.on('hidden', hidden => { if (table) table.appHidden(pid, !!hidden); });
  socket.on('wait', (on, cb) => { if (!table) return reply(cb, 'Not at a table'); reply(cb, on ? table.joinWait(pid) : table.leaveWait(pid)); });
  socket.on('stand', cb => { if (table) table.stand(pid); reply(cb); });
  socket.on('start', cb => { if (!table) return reply(cb, 'Not at a table'); reply(cb, table.start(pid)); });
  socket.on('act', (msg, cb) => {
    if (!table || !msg) return reply(cb, 'Not at a table');
    let val = msg.value;
    if (msg.kind === 'bid') val = val === null || val === 0 ? null : Number(val);
    if (msg.kind === 'play') val = Number(val);
    if (msg.kind === 'trump') val = String(val);
    if (msg.kind === 'go') val = val ? 1 : 0; // Khul: go for all 13 (1) or end the hand (0)
    const err = table.act(pid, msg.kind, val);
    reply(cb, err);
    const F = table.first;
    if (!err && F && F.pid === pid) { const rank = { bid: 1, trump: 2, play: 3 }[msg.kind] || 0; if (rank > F.rank) { F.rank = rank; firstStep(pid, rank, 0, { step: ['started', 'bid', 'trump', 'card'][rank] }); } }
  });
  // Declare victory / Game decided: Allow or Don't allow, End game or Keep playing (manager, Dec 19 2026)
  socket.on('vote', (msg, cb) => {
    if (!table || !msg) return reply(cb, 'Not at a table');
    reply(cb, table.voteAnswer(pid, !!msg.yes));
  });
  socket.on('coach', (msg, cb) => {
    if (msg && msg.seen) { const F = table && table.first; if (F && F.pid === pid && !F.done) F.last = String(msg.seen).slice(0, 30); return reply(cb); } // first game: last tip shown
    if (table) table.coach(pid, msg); reply(cb);
  });
  socket.on('hint', cb => { const h = table && table.hint(pid); reply(cb, h ? null : 'No hint', h || {}); });
  socket.on('setLimit', (lim, cb) => { if (!table) return reply(cb, 'Not at a table'); reply(cb, table.setLimit(pid, Number(lim))); });
  socket.on('next', cb => { if (table) table.dealNow(pid); reply(cb); });
  socket.on('again', cb => { if (!table) return reply(cb, 'Not at a table'); reply(cb, table.playAgain(pid)); });
  // Leave on purpose: free the seat and forget this table, so it no longer shows as "Your game"
  socket.on('leaveTable', cb => { const t = table; if (t) t.stand(pid); leave('Leave button'); if (t) t.forget(pid); reply(cb); });
  // ---- accounts ----
  const signedIn = async (user, cb) => {
    const profile = await A.load(user);
    // A Google test phone that signs up (e.g. "Ron Berry", Dec 19 2026): mark the new account so admin sign-ups and stats leave it out
    if (S.isTest(pid) && !(profile.equipped && profile.equipped.test) && profile.created_at && Date.now() - new Date(profile.created_at) < 864e5) {
      profile.equipped = { ...(profile.equipped || {}), test: true }; A.save(profile);
    }
    if (socket.data.uid && socket.data.uid !== profile.id) goOffline(socket.data.uid, socket);
    pidAuth.set(pid, { profile });
    socket.data.uid = profile.id; goOnline(profile.id, socket); if (socket.data.app) PUSH.linkUid(pid, profile.id);
    F.links(profile.id).then(l => socket.emit('friend:count', [...l.values()].filter(x => x.status === 'pending' && !x.mine).length)).catch(() => {});
    S.playerSeen(pid, true, name, profile.id);
    S.firstSeen(pid, 'signed in as ' + String(profile.name || '').slice(0, 30), { uid: String(profile.id) });
    if (socket.data.app) S.appSeen(pid, profile.id);
    const daily = A.claimDaily(profile);
    let saved = takeGuestGain(pid, profile);
    // Everything earned as a guest on this phone moves into the account
    { let gp = pidGuest.get(pid); if (!gp && A.enabled) { try { gp = await A.loadGuest(pid, name, false); } catch (e) { gp = null; } }
      if (gp && (gp.xp || gp.games || (gp.owned || []).length > 1 || gp.coins > 50)) { const m = A.mergeGuest(profile, gp); if (m) saved = { xp: (saved ? saved.xp : 0) + m.xp, coins: (saved ? saved.coins : 0) + m.coins }; }
      pidGuest.delete(pid); }
    if (table) table.broadcast();
    reply(cb, null, { profile: A.view(profile), daily });
    if (saved) socket.emit('profile', { profile: A.view(profile), gain: saved, saved: true });
  };
  socket.on('auth', async (token, cb) => {
    try { const user = await A.verify(String(token || '')); if (!user) return reply(cb, 'Sign-in expired. Please sign in again.'); await signedIn(user, cb); }
    catch (e) { console.error('auth', e.message); reply(cb, 'Could not load your profile. Try again in a minute.'); }
  });
  socket.on('devLogin', async (nm, cb) => {
    if (!A.DEV || A.enabled) return reply(cb, 'Not available');
    await signedIn({ id: 'dev-' + pid, name: cleanName(nm), avatar: '' }, cb);
  });
  // Not signed in: load (or make) this phone's guest profile
  socket.on('guest', async cb => {
    if (pidAuth.has(pid)) return reply(cb, 'Signed in');
    try {
      const g = await A.loadGuest(pid, name); pidGuest.set(pid, g);
      if (name && name !== 'Player' && g.name !== name) { g.name = name.slice(0, 14); A.save && A.save(g); }
      if (guestSkill.get(pid)) A.setSkill(g, guestSkill.get(pid)); // stage the phone already reached
      const daily = g._unsaved ? 0 : A.claimDaily(g); // daily coins once they have played
      if (table) table.broadcast();
      reply(cb, null, { profile: A.view(g), daily });
    } catch (e) { console.error('guest', e.message); reply(cb, 'Could not load your progress'); }
  });
  socket.on('signout', cb => { if (socket.data.uid) { goOffline(socket.data.uid, socket); socket.data.uid = null; if (socket.data.app) PUSH.linkUid(pid, null); } pidAuth.delete(pid); if (table) table.broadcast(); reply(cb); });
  socket.on('deleteAccount', async cb => {
    const id = socket.data.uid; if (!id) return reply(cb, 'Not signed in');
    const err = await A.deleteAccount(id); if (err) return reply(cb, err);
    const m = online.get(id); if (m) for (const sk of m.values()) sk.data.uid = null;
    online.delete(id);
    for (const [k, v] of pidAuth) if (v.profile && v.profile.id === id) pidAuth.delete(k);
    if (table) table.broadcast();
    reply(cb);
  });
  socket.on('buy', (item, cb) => {
    const pr = profOf(pid); if (!pr) return reply(cb, 'Please wait a moment and try again'); const a = { profile: pr };
    const err = A.buy(a.profile, String(item)); reply(cb, err, { profile: A.view(a.profile) });
  });
  socket.on('setPic', async (val, cb) => {
    const pr = profOf(pid); if (!pr) return reply(cb, 'Please wait a moment and try again'); const a = { profile: pr };
    const now = Date.now(); if (socket.data.lastPic && now - socket.data.lastPic < 1500) return reply(cb, 'Slow down a little'); socket.data.lastPic = now;
    const err = await A.setPic(a.profile, val);
    if (!err && table) table.broadcast();
    reply(cb, err, { profile: A.view(a.profile) });
  });
  socket.on('leaderboard', async (sort, cb) => {
    const now = Date.now(); if (socket.data.lastLb && now - socket.data.lastLb < 800) return reply(cb, 'Slow down a little'); socket.data.lastLb = now;
    if (!A.enabled && !A.DEV) return reply(cb, null, { list: [], mine: null, off: true });
    try { const a = pidAuth.get(pid); reply(cb, null, await A.leaderboard(String(sort), a ? a.profile : null)); }
    catch (e) { console.error('leaderboard', e.message); reply(cb, 'Leaderboard is not available right now'); }
  });
  // My last games (hand replays to watch later)
  socket.on('myGames', async (a, b) => {
    const cb = typeof a === 'function' ? a : b; // the app sends no data, so the callback comes first
    const now = Date.now(); if (socket.data.lastMg && now - socket.data.lastMg < 800) return reply(cb, 'Slow down a little'); socket.data.lastMg = now;
    try { const a = pidAuth.get(pid); reply(cb, null, { list: await RP.myGames(pid, a ? a.profile.id : null) }); }
    catch (e) { console.error('myGames', e.message); reply(cb, 'Could not load your games'); }
  });
  // ---- friends ----
  const meId = () => { const a = pidAuth.get(pid); return a ? a.profile.id : null; };
  const friendErr = (e, cb) => { console.error('friends', e.message); reply(cb, 'Friends are not available right now. Try again later.'); };
  socket.on('friend:add', async (id, cb) => {
    const me = meId(); if (!me) return reply(cb, 'Sign in to add friends');
    try {
      const r = await F.add(me, String(id)); if (r.error) return reply(cb, r.error);
      const myName = pidAuth.get(pid).profile.name;
      if (r.requested) emitTo(String(id), 'friend:notify', { kind: 'request', name: myName });
      if (r.accepted) emitTo(String(id), 'friend:notify', { kind: 'accepted', name: myName });
      reply(cb, null, { status: r.status });
    } catch (e) { friendErr(e, cb); }
  });
  socket.on('friend:accept', async (id, cb) => {
    const me = meId(); if (!me) return reply(cb, 'Sign in first');
    try { const r = await F.accept(me, String(id)); if (r.error) return reply(cb, r.error); emitTo(String(id), 'friend:notify', { kind: 'accepted', name: pidAuth.get(pid).profile.name }); reply(cb, null, { status: r.status }); }
    catch (e) { friendErr(e, cb); }
  });
  socket.on('friend:remove', async (id, cb) => {
    const me = meId(); if (!me) return reply(cb, 'Sign in first');
    try { await F.remove(me, String(id)); reply(cb, null, { status: 'none' }); } catch (e) { friendErr(e, cb); }
  });
  socket.on('friends', async cb => {
    const me = meId(); if (!me) return reply(cb, 'Sign in to see your friends');
    try {
      const l = await F.links(me), ids = [...l.keys()];
      const ppl = await A.people(ids);
      const canPush = await PUSH.reachable(ids.filter(id => !online.has(id) && l.get(id).status === 'accepted'));
      const list = ppl.map(p => {
        const lk = l.get(p.id), on = online.get(p.id);
        let at = null; if (on) for (const sk of on.values()) if (sk.data.tableCode) at = sk.data.tableCode;
        return { ...p, status: lk.status === 'accepted' ? 'friend' : lk.mine ? 'sent' : 'incoming', online: !!on, push: !on && canPush.has(p.id), here: !!(table && at === table.code) };
      });
      list.sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name));
      reply(cb, null, { list });
    } catch (e) { friendErr(e, cb); }
  });
  socket.on('invite', async (ids, cb) => {
    const me = meId(); if (!me) return reply(cb, 'Sign in to invite friends');
    if (!table) return reply(cb, 'Open a table first');
    const now = Date.now(); if (socket.data.lastInvite && now - socket.data.lastInvite < 3000) return reply(cb, 'Slow down a little'); socket.data.lastInvite = now;
    try {
      const l = await F.links(me);
      const friends = (Array.isArray(ids) ? ids.map(String) : [...l.keys()]).filter(id => l.get(id) && l.get(id).status === 'accepted');
      const targets = friends.filter(id => online.has(id)).slice(0, 50);
      const from = pidAuth.get(pid).profile;
      for (const id of targets) emitTo(id, 'invite', { from: from.name, av: A.avOf(from), code: table.code, n: table.n, joker: table.joker, playing: table.phase === 'game' });
      // Friends whose app is closed get a notification instead (only when picked by name, not "invite all")
      let pushed = 0;
      if (Array.isArray(ids)) pushed = await PUSH.invite(friends.filter(id => !online.has(id)).slice(0, 20), from.name, table.code, table.n, table.joker, table.khul);
      reply(cb, null, { sent: targets.length + pushed });
    } catch (e) { friendErr(e, cb); }
  });
  // Player card: tap a seat to see that player's profile
  socket.on('card', async (realSeat, cb) => {
    if (!table) return reply(cb, 'Not at a table');
    const s = table.seats[Number(realSeat)]; if (!s) return reply(cb, 'No such seat');
    if (s.bot) return reply(cb, null, { card: { name: s.name, bot: true } });
    const a = s.pid && pidAuth.get(s.pid);
    if (!a) return reply(cb, null, { card: { name: s.name, guest: true } });
    const v = A.view(a.profile), mine = pidAuth.get(pid);
    let friend = null;
    if (mine && mine.profile.id !== a.profile.id) { try { friend = await F.status(mine.profile.id, a.profile.id); } catch (e) { friend = null; } }
    reply(cb, null, { card: { fid: a.profile.id, friend, me: !!(mine && mine.profile.id === a.profile.id), name: s.name, fullName: v.name, av: v.av, level: v.level, games: v.games, wins: v.wins, hands: v.hands, handWins: v.handWins, bidsMade: v.bidsMade, bidsTotal: v.bidsTotal, sweeps: v.sweeps, since: a.profile.created_at || null } });
  });
  // Report a player from their player card. Saved with their last chat lines at this table for the admin page.
  socket.on('report', async (msg, cb) => {
    if (!table || !msg) return reply(cb, 'Not at a table');
    const s = table.seats[Number(msg.real)], reason = String(msg.reason || '');
    if (!s || s.bot || !s.pid || s.pid === pid) return reply(cb, 'You can only report other players');
    if (!R.REASONS.includes(reason)) return reply(cb, 'Pick a reason');
    const done = socket.data.reported || (socket.data.reported = new Set()), key = table.code + ':' + s.pid;
    if (done.has(key)) return reply(cb, null, { already: true });
    if (done.size >= 10) return reply(cb, 'Too many reports. Try again later.');
    done.add(key);
    const me = table.players.get(pid), myAuth = pidAuth.get(pid), theirAuth = pidAuth.get(s.pid);
    const chat = table.chatLog.filter(m => m.pid === s.pid).slice(-20).map(m => ({ t: m.text, at: m.ts }));
    try {
      await R.add({ table_code: table.code, reason, reporter_name: me ? me.name : name, reporter_pid: pid, reporter_uid: myAuth ? myAuth.profile.id : null,
        reported_name: s.name, reported_pid: s.pid, reported_uid: theirAuth ? theirAuth.profile.id : null, chat });
      reply(cb);
    } catch (e) { console.error('report', e.message); done.delete(key); reply(cb, 'Could not send the report. Try again in a minute.'); }
  });
  socket.on('equip', (item, cb) => {
    const pr = profOf(pid); if (!pr) return reply(cb, 'Please wait a moment and try again'); const a = { profile: pr };
    const err = A.equip(a.profile, String(item)); reply(cb, err, { profile: A.view(a.profile) });
  });

  socket.on('chat', (text, cb) => {
    if (!table) return reply(cb, 'Not at a table');
    const now = Date.now(); if (socket.data.lastChat && now - socket.data.lastChat < 700) return reply(cb, 'Slow down a little');
    socket.data.lastChat = now;
    reply(cb, table.chat(pid, text));
  });
  socket.on('chatHistory', cb => { reply(cb, null, { list: table ? table.chatHistory(pid) : [] }); });
  socket.on('sticker', (id, cb) => {
    if (!table || !STK.has(String(id))) return reply(cb);
    const now = Date.now(); if (socket.data.lastReact && now - socket.data.lastReact < 1500) return reply(cb, 'Slow down a little');
    socket.data.lastReact = now;
    const p = table.players.get(pid); if (p && p.seat != null) { table.fx('sticker', { seat: p.seat, id: String(id) }); table.rec({ t: 'k', s: p.seat, id: String(id) }); }
    reply(cb);
  });
  socket.on('react', (emo, cb) => {
    const allowed = ['👏', '😂', '😮', '🔥', '😢', '🙏'];
    if (!table || !allowed.includes(emo)) return reply(cb);
    const now = Date.now(); if (socket.data.lastReact && now - socket.data.lastReact < 1200) return reply(cb);
    socket.data.lastReact = now;
    const p = table.players.get(pid); if (p && p.seat != null) { table.fx('react', { seat: p.seat, emo }); table.rec({ t: 'e', s: p.seat, e: emo }); }
    reply(cb);
  });
  // ---- voice chat: the server only passes connection messages between players' phones ----
  const voiceLeave = () => {
    if (table && table.voice.delete(socket.id)) { io.to(table.code).emit('voice:left', socket.id); table.broadcast(); }
  };
  socket.on('voice:join', async cb => {
    if (!table) return reply(cb, 'Not at a table');
    if (!table.voice.has(socket.id) && table.voice.size >= MAX_VOICE) return reply(cb, 'Voice chat is full (8 people).');
    const peers = [...table.voice.keys()].filter(id => id !== socket.id);
    table.voice.set(socket.id, { pid, muted: false });
    table.broadcast();
    reply(cb, null, { peers, ice: await iceServers(), me: socket.id });
  });
  socket.on('voice:leave', cb => { voiceLeave(); reply(cb); });
  socket.on('voice:mute', (m, cb) => {
    if (table && table.voice.has(socket.id)) { table.voice.get(socket.id).muted = !!m; table.broadcast(); }
    reply(cb);
  });
  socket.on('voice:talk', on => {
    if (!table || !table.voice.has(socket.id)) return;
    const now = Date.now(); if (socket.data.lastTalk && now - socket.data.lastTalk < 150) return; socket.data.lastTalk = now;
    socket.to(table.code).emit('voice:talk', { sid: socket.id, on: !!on });
  });
  socket.on('voice:signal', msg => {
    if (!table || !msg || typeof msg.to !== 'string') return;
    if (!table.voice.has(socket.id) || !table.voice.has(msg.to)) return;
    const s = JSON.stringify(msg.data || null); if (s.length > 20000) return;
    io.to(msg.to).emit('voice:signal', { from: socket.id, data: msg.data });
  });

  socket.on('disconnect', () => { if (socket.data.uid) goOffline(socket.data.uid, socket); leave('closed the app or lost internet'); });
});

// ---- private admin page: set ADMIN_PASS on Render, then open /admin ----
// Admin "Tables now" (manager, Dec 19 2026): every table, private or public, who made it, who is in it and what it is doing
function adminTable(t, now) {
  const inApp = pid => [...t.clients.values()].some(c => c.pid === pid && c.socket.data.app);
  const seats = t.seats.map((s, i) => {
    if (s.bot || !s.pid) return { name: s.name, bot: true, team: i % 2 };
    const p = t.players.get(s.pid) || {};
    return { name: s.name, team: i % 2, online: !!p.connected, away: !!p.away, app: inApp(s.pid), signed: pidAuth.has(s.pid) };
  });
  const watchers = [...t.players.entries()].filter(([, p]) => p.seat == null && p.connected).map(([pid, p]) => ({ name: p.name, app: inApp(pid) }));
  const G = t.G, host = t.players.get(t.hostId);
  let hand = null;
  if (t.phase === 'game' && G) hand = { no: G.handNo, phase: G.phase, score: G.score || 0, trump: G.trump || null, tricks: G.tricksWon || [0, 0],
    bid: G.bid ? { name: (t.seats[G.bid.seat] || {}).name || '?', v: G.bid.value, team: G.bid.seat % 2 } : null };
  return { code: t.code, n: t.n, joker: t.joker, khul: !!t.khul, limit: t.limit, pub: t.pub, practice: !!t.guided, beginner: !!t.beginnerTable,
    phase: t.phase, hand, maker: t.maker || null, host: host ? host.name : '?', hostOnline: !!(host && host.connected), seats, watchers, waiting: t.waitList.length,
    ageMin: Math.round((now - (t.createdAt || now)) / 60000), idleMin: Math.round((now - t.lastActive) / 60000) };
}
const adminHtml = fs.readFileSync(path.join(__dirname, 'admin', 'admin.html'), 'utf8');
const adminFails = new Map(); // ip -> { n, at }
function adminOk(req) {
  const pass = process.env.ADMIN_PASS || '';
  const ip = req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0].trim() : req.ip;
  const f = adminFails.get(ip);
  if (f && f.n >= 8 && Date.now() - f.at < 15 * 60 * 1000) return 'locked';
  const given = String(req.headers['x-admin-key'] || '');
  const crypto = require('crypto');
  const ok = pass.length >= 6 && given.length === pass.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(pass));
  if (!ok) { adminFails.set(ip, { n: (f && Date.now() - f.at < 15 * 60 * 1000 ? f.n : 0) + 1, at: Date.now() }); if (adminFails.size > 1000) adminFails.clear(); return 'bad'; }
  adminFails.delete(ip); return 'ok';
}
app.get('/admin', (_req, res) => { res.set('Cache-Control', 'no-store'); res.set('X-Robots-Tag', 'noindex'); res.type('html').send(adminHtml); });
app.get('/admin/data', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!process.env.ADMIN_PASS) return res.status(503).json({ error: 'Admin page is not set up yet. Add ADMIN_PASS on Render.' });
  const ok = adminOk(req);
  if (ok === 'locked') return res.status(429).json({ error: 'Too many wrong tries. Wait 15 minutes.' });
  if (ok !== 'ok') return res.status(401).json({ error: 'Wrong password' });
  let inApp = 0; for (const s of io.of('/').sockets.values()) if (s.data.app) inApp++;
  const live = { inApp, online: io.engine.clientsCount, tables: tables.size, playing: 0, waiting: 0, people: 0, modes: { 4: 0, 6: 0, 8: 0, joker: 0 } };
  for (const t of tables.values()) {
    const humans = t.seats.filter(s => !s.bot && s.pid).length;
    if (t.phase === 'game') { live.playing++; live.people += humans; live.modes[t.n]++; if (t.joker) live.modes.joker++; } else if (t.phase === 'lobby') {
      live.waiting++;
      // Who is behind each waiting table (admin wanted to know why tables sit unstarted)
      const host = t.players.get(t.hostId), now = Date.now();
      (live.waitList = live.waitList || []).push({ host: host ? host.name : '?', hostOnline: !!(host && host.connected), inApp: !!(host && [...t.clients.values()].some(c => c.pid === t.hostId && c.socket.data.app)),
        n: t.n, joker: t.joker, khul: !!t.khul, pub: t.pub, beginner: !!t.beginnerTable, seated: humans, online: [...t.players.values()].filter(p => p.connected).length,
        ageMin: Math.round((now - (t.createdAt || now)) / 60000), idleMin: Math.round((now - t.lastActive) / 60000) });
    }
  }
  live.tableList = [...tables.values()].map(t => adminTable(t, Date.now()));
  const play = await Promise.race([P.report(), new Promise(r => setTimeout(() => r({ loading: true }), 8000))]).catch(e => ({ error: e.message }));
  try { res.json({ live, play, ...(await S.report()), today: S.dayOf() }); }
  catch (e) { console.error('admin report', e.message); res.json({ live, daily: [], top: [], accounts: 0, today: S.dayOf(), error: 'Saved stats could not load. Did you run supabase-stats.sql in Supabase?' }); }
});

// Stickers on the admin page: list, upload, remove
const adminGate = (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!process.env.ADMIN_PASS) { res.status(503).json({ error: 'Admin page is not set up yet. Add ADMIN_PASS on Render.' }); return false; }
  const ok = adminOk(req);
  if (ok === 'locked') { res.status(429).json({ error: 'Too many wrong tries. Wait 15 minutes.' }); return false; }
  if (ok !== 'ok') { res.status(401).json({ error: 'Wrong password' }); return false; }
  return true;
};
app.get('/admin/stickers', async (req, res) => { if (!adminGate(req, res)) return; await STK.load(); res.json({ list: STK.list() }); });
app.post('/admin/stickers', express.json({ limit: '500kb' }), async (req, res) => {
  if (!adminGate(req, res)) return;
  try { const r = await STK.add(req.body && req.body.line, req.body && req.body.data); if (r.error) return res.status(400).json(r); res.json({ ok: true, ...r }); }
  catch (e) { console.error('sticker add', e.message); res.status(500).json({ error: 'Could not save. Did you run supabase-stickers.sql in Supabase?' }); }
});
app.delete('/admin/stickers/:id', async (req, res) => {
  if (!adminGate(req, res)) return;
  try { const r = await STK.remove(String(req.params.id)); if (r.error) return res.status(400).json(r); res.json({ ok: true }); }
  catch (e) { console.error('sticker remove', e.message); res.status(500).json({ error: 'Could not remove the sticker' }); }
});

app.get('/admin/player', async (req, res) => {
  if (!adminGate(req, res)) return;
  try {
    const list = await S.findPlayer(req.query.q);
    // Last games with hand replays (kept 7 days): guests by phone id, accounts by account id (Dec 11 2026)
    const games = await Promise.all(list.map(r => RP.myGames(r.guest ? r.id : '-', r.guest ? null : r.id, 8).catch(() => [])));
    res.json({ list: list.map((r, i) => ({ ...r, level: A.levelOf(r.xp || 0), last: games[i] })) });
  }
  catch (e) { console.error('admin player', e.message); res.json({ list: [], error: 'Could not search players' }); }
});
// Send a notification by hand from the admin page (manager, Dec 19 2026): to chosen phones or to everyone with notifications on
app.get('/admin/push', async (req, res) => {
  if (!adminGate(req, res)) return;
  try { res.json({ on: PUSH.enabled(), list: await PUSH.phones() }); }
  catch (e) { console.error('admin push list', e.message); res.json({ on: PUSH.enabled(), list: [], error: 'Could not load the phones. Did you run supabase-push.sql in Supabase?' }); }
});
app.post('/admin/push', express.json({ limit: '20kb' }), async (req, res) => {
  if (!adminGate(req, res)) return;
  const b = req.body || {}, title = String(b.title || '').trim().slice(0, 80), body = String(b.body || '').trim().slice(0, 240);
  if (!title || !body) return res.status(400).json({ error: 'Write a title and a message' });
  const to = b.to === 'all' ? 'all' : Array.isArray(b.to) ? [...new Set(b.to.map(cleanPid).filter(Boolean))].slice(0, 200) : [];
  if (to !== 'all' && !to.length) return res.status(400).json({ error: 'Choose who gets it' });
  try {
    const r = await PUSH.sendNow(to, { title, body, url: 'https://www.pattaparty.com/' });
    if (!r.error) console.log(`[push] admin sent "${title}" to ${to === 'all' ? 'everyone' : to.length + ' phone(s)'}: ${r.sent} sent of ${r.of}`);
    res.status(r.error ? 503 : 200).json(r);
  } catch (e) { console.error('admin push', e.message); res.status(500).json({ error: 'Could not send. ' + e.message }); }
});
app.get('/admin/reports', async (req, res) => {
  if (!adminGate(req, res)) return;
  try { res.json({ list: await R.list() }); }
  catch (e) { console.error('reports', e.message); res.json({ list: [], error: 'Reports could not load. Did you run supabase-reports.sql in Supabase?' }); }
});

// Close tables nobody has used for a while
setInterval(() => {
  const now = Date.now();
  for (const [code, t] of tables) {
    const idle = now - t.lastActive;
    if ((!t.humansConnected() && idle > 10 * 60 * 1000) || idle > 3 * 60 * 60 * 1000) { t.destroy(); tables.delete(code); }
  }
}, 60 * 1000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('Patta Party running on port ' + PORT));
// A deploy stops this server: note how many real games it ended (shows in Render's logs)
process.on('SIGTERM', () => { console.log(`[stop] tables=${tables.size} playing=${playingNow()}`); process.exit(0); });
