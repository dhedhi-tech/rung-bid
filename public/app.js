/* Patta Party online client. The server runs the game; this page draws it and sends your moves. */
const SUITS = ['S', 'H', 'C', 'D'];
const SYM = { S: '♠', H: '♥', D: '♦', C: '♣' };
const SNAME = { S: 'Spades', H: 'Hearts', D: 'Diamonds', C: 'Clubs' };
const RED = s => s === 'H' || s === 'D';
const RL = r => ({ 11: 'J', 12: 'Q', 13: 'K', 14: 'A' })[r] || String(r);
const isJ = c => c.s === 'J';
const TARGET = 52;
const $ = id => document.getElementById(id);
const coarse = matchMedia('(pointer: coarse)').matches;
const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/* ---------- identity ---------- */
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
};
// A link opened from the "open in browser" help carries the player id, so the seat comes along
const urlPid = (new URLSearchParams(location.search).get('p') || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
if (urlPid) { store.set('rb-pid', urlPid); }
// Has this phone played here before? (checked before anything below saves a name)
const freshPhone = !['rb-first', 'rb-started', 'rb-name', 'rb-coached', 'rb-tut-seen', 'rb-games-done'].some(k => store.get(k));
const urlName = (new URLSearchParams(location.search).get('n') || '').slice(0, 14);
if (urlName && !store.get('rb-name')) store.set('rb-name', urlName);
let pid = store.get('rb-pid');
if (!pid) { pid = 'p' + Math.random().toString(36).slice(2) + Date.now().toString(36); store.set('rb-pid', pid); }
let myName = store.get('rb-name') || '';
let tableCode = (new URLSearchParams(location.search).get('t') || '').toUpperCase() || null;
// Came by invite (manager, Dec 18 2026): a phone whose first visit is a friend's table link, before it has played anything
// here, is tagged 'invite' (admin "Where new players came from"; Play links on the website then carry utm_source=invite). Nothing shown.
if (tableCode && !urlPid && freshPhone && !store.get('rb-came') && tableCode !== store.get('rb-table')) store.set('rb-came', 'invite');
const cameByInvite = () => store.get('rb-came') === 'invite';
// Hand replay (Nov 29 2026): /?rp=<id>&me=<seat> plays a saved hand on this same game screen (replay-play.js), no server game
const RP_ID = (new URLSearchParams(location.search).get('rp') || '').replace(/[^\w-]/g, '').slice(0, 30) || null;
let homeN = 4, homeJ = false, homeL = 6, homePub = true, homeCoach = true, homeSwap = false, homeK = false; // homeK: Khul (testers' beta) // Quick (6 hands) by default (manager, Dec 10 2026)
const limitName = l => (l === 6 ? 'Quick · 6 hands' : l === 10 ? 'Normal · 10 hands' : 'Full · no hand limit');

/* ---------- sound ---------- */
let AC = null, muted = store.get('rb-muted') === '1';
function ac() { if (muted) return null; try { if (!AC) AC = new (window.AudioContext || window.webkitAudioContext)(); if (AC.state === 'suspended') AC.resume(); return AC; } catch (e) { return null; } }
function tone(f, t0, dur, { type = 'sine', vol = .18, slide = 0 } = {}) {
  const c = ac(); if (!c) return; const t = c.currentTime + t0;
  const o = c.createOscillator(), g = c.createGain(); o.type = type; o.frequency.setValueAtTime(f, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(f * slide, t + dur);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + .012); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur + .02);
}
function noise(t0, dur, { vol = .25, freq = 2500, q = .8, type = 'bandpass' } = {}) {
  const c = ac(); if (!c) return; const t = c.currentTime + t0;
  const len = Math.ceil(c.sampleRate * dur), buf = c.createBuffer(1, len, c.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2);
  const src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain(); src.buffer = buf; f.type = type; f.frequency.value = freq; f.Q.value = q; g.gain.value = vol;
  src.connect(f).connect(g).connect(c.destination); src.start(t);
}
const SFX = {
  deal() { for (let i = 0; i < 4; i++) noise(i * .07, .05, { vol: .12, freq: 3500 }); },
  card() { noise(0, .07, { vol: .3, freq: 1800, q: 1.2 }); tone(180, 0, .06, { type: 'triangle', vol: .08 }); },
  bid(v) { const base = 330 * Math.pow(2, (v - 6) / 12 * 2); tone(base, 0, .14, { type: 'triangle', vol: .16 }); tone(base * 1.5, .09, .22, { type: 'triangle', vol: .16 }); },
  support() { tone(523, 0, .12, { type: 'triangle' }); tone(659, .08, .12, { type: 'triangle' }); tone(784, .16, .25, { type: 'triangle' }); },
  pass() { tone(220, 0, .12, { type: 'sine', vol: .08, slide: .8 }); },
  trump() { [392, 494, 587].forEach((f, i) => tone(f, i * .06, .6, { type: 'triangle', vol: .11 })); tone(784, .2, .5, { type: 'sine', vol: .08 }); },
  cut() { noise(0, .28, { vol: .35, freq: 900, q: .6, type: 'highpass' }); tone(140, .18, .25, { type: 'square', vol: .12, slide: .5 }); tone(880, .2, .18, { type: 'sawtooth', vol: .05, slide: .6 }); },
  trickUs() { tone(784, 0, .12, { vol: .14 }); tone(1047, .09, .22, { vol: .14 }); },
  trickThem() { tone(392, 0, .12, { vol: .11 }); tone(330, .09, .2, { vol: .11 }); },
  turn() { tone(988, 0, .08, { vol: .07 }); },
  joker() {
    // Missile: a falling whistle and rising whoosh, then a loud blast with a long rumble
    const c = ac(); if (!c) return;
    const t = c.currentTime, out = c.createDynamicsCompressor(), boost = c.createGain();
    out.threshold.value = -18; out.ratio.value = 6; out.attack.value = .002; out.release.value = .3; boost.gain.value = .9;
    out.connect(boost).connect(c.destination);
    const osc = (type, f0, f1, t0, dur, vol) => {
      const o = c.createOscillator(), g = c.createGain(); o.type = type;
      o.frequency.setValueAtTime(f0, t + t0); o.frequency.exponentialRampToValueAtTime(f1, t + t0 + dur);
      g.gain.setValueAtTime(.0001, t + t0); g.gain.exponentialRampToValueAtTime(vol, t + t0 + Math.min(.08, dur / 3)); g.gain.exponentialRampToValueAtTime(.0001, t + t0 + dur);
      o.connect(g).connect(out); o.start(t + t0); o.stop(t + t0 + dur + .05);
    };
    const nz = (t0, dur, vol, type, f0, f1, attack = .01) => {
      const len = Math.ceil(c.sampleRate * dur), buf = c.createBuffer(1, len, c.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      const src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain(); src.buffer = buf; f.type = type; f.Q.value = .7;
      f.frequency.setValueAtTime(f0, t + t0); f.frequency.exponentialRampToValueAtTime(f1, t + t0 + dur);
      g.gain.setValueAtTime(.0001, t + t0); g.gain.exponentialRampToValueAtTime(vol, t + t0 + attack); g.gain.exponentialRampToValueAtTime(.0001, t + t0 + dur);
      src.connect(f).connect(g).connect(out); src.start(t + t0);
    };
    const hit = .75;
    osc('sine', 2200, 520, 0, hit, .22);                 // incoming whistle
    osc('triangle', 2210, 525, 0, hit, .08);             // slight wobble in the whistle
    nz(0, hit, .35, 'bandpass', 600, 3000, hit * .9);    // rising whoosh
    nz(hit, .12, 1.2, 'bandpass', 2400, 1200, .003);     // slap
    nz(hit, .06, .7, 'highpass', 5000, 3000, .002);      // crack
    osc('sine', 150, 32, hit, .9, .9);                   // boom
    osc('triangle', 70, 28, hit + .02, 1.6, .6);         // sub rumble
    nz(hit + .02, 2.0, 1, 'lowpass', 1400, 120, .02);    // blast rumble that fades out
    nz(hit + .3, 1.4, .25, 'bandpass', 900, 300, .05);   // debris
  },
  win() { [523, 659, 784, 1047].forEach((f, i) => tone(f, i * .11, .35, { type: 'triangle', vol: .16 })); },
  lose() { [392, 349, 311, 262].forEach((f, i) => tone(f, i * .14, .35, { type: 'triangle', vol: .12 })); },
  pop() { tone(660, 0, .08, { vol: .08 }); },
  fanfare() { [523, 659, 784, 1047, 784, 1047, 1319].forEach((f, i) => tone(f, i * .12, i === 6 ? .7 : .22, { type: 'triangle', vol: .16 })); [262, 392, 523].forEach(f => tone(f, .84, .9, { type: 'sine', vol: .07 })); },
};
// No game sounds from a tab or app that isn't on screen (e.g. an old table left open in WhatsApp's browser)
function sfx(name, ...a) { if (document.hidden) return; try { SFX[name](...a); } catch (e) {} }

const sockReady = []; // socket listeners registered once the connection object exists
/* ---------- state ---------- */
let S = null;              // latest view from the server
let deadlineAt = 0, deadlineTotal = 1;
let prevHandIds = new Set(), newIds = null; // newIds: id -> order the card was dealt
// First coached hand: deal your cards one by one, slowly (manager, Nov 21 2026)
const slowDeal = () => !!(S && S.guided && S.handNo === 1 && store.get('rb-first') !== 'done');
let selected = null, sweepTo = null, lastAskKey = '';
let modalKind = null, leaveArmed = false, shownHand = null, shownHost = null;

const me0 = () => S && !S.spectator;
const nm = s => (s === 0 && me0() ? 'You' : (S.seats[s] ? S.seats[s].name : '?'));
const modeName = () => `${S.joker ? 'Joker' : 'Classic'}${S.khul ? ' · Khul' : ''}`;
const tcls = s => (s % 2 === 0 ? 'ta' : 'tb');
const teamName = t => (S && S.spectator ? (t === 0 ? 'Orange team' : 'Blue team') : (t === 0 ? 'Your team' : 'Opponents'));
const teamTag = s => (S.spectator ? (s % 2 === 0 ? 'Orange' : 'Blue') : s === 0 ? 'Your team' : s % 2 === 0 ? 'Partner' : 'Opponent');
const pnShort = s => `<span class="pn ${tcls(s)}">${esc(nm(s))}</span>`;
const pn = s => `<span class="pn ${tcls(s)}">${esc(nm(s))}${s !== 0 || !me0() ? `<small> · ${S.spectator ? teamTag(s).toLowerCase() : s % 2 === 0 ? 'your team' : 'opponent'}</small>` : ''}</span>`;
const need = () => Math.max(7, S.bid.value);

function perms(a) { if (a.length < 2) return [a]; return a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map(p => [x, ...p])); }
function suitOrder(h) {
  const present = SUITS.filter(s => h.some(c => c.s === s)); let best = present, bs = -1;
  for (const p of perms(present)) {
    if (S.trump && present.includes(S.trump) && p[0] !== S.trump) continue;
    let sc = 0; for (let i = 1; i < p.length; i++) if (RED(p[i]) !== RED(p[i - 1])) sc++;
    if (sc > bs) { bs = sc; best = p; }
  }
  return best;
}
function sortHand(h) { const order = suitOrder(h), ix = s => (s === 'J' ? 99 : order.indexOf(s)); return h.slice().sort((a, b) => ix(a.s) - ix(b.s) || b.r - a.r); }
function seatAngle(seat) { return Math.PI / 2 + seat * 2 * Math.PI / S.n; }
function halfW() { const tw = ($('table') && $('table').clientWidth) || 800; return Math.min(44, Math.max(30, 50 - (62 / tw) * 100)); }
// Round seats sit on the edge of the table, leaving the middle free for the cards
function seatHalfW() { const tw = ($('table') && $('table').clientWidth) || 800; return Math.min(45, Math.max(36, 50 - (36 / tw) * 100)); }
function seatPos(seat) { const a = seatAngle(seat); return { x: 50 + seatHalfW() * Math.cos(a), y: 50 + 44.5 * Math.sin(a) }; }
// Played cards sit close to the player who played them
function trickPos(seat) { const a = seatAngle(seat), rx = seatHalfW() - 19, ry = S.n === 4 ? 29 : 31; return { x: 50 + rx * Math.cos(a), y: 50 + ry * Math.sin(a) }; }
let jokerN = 0;
const JOKER_SVG = '<svg class="j-art" viewBox="0 0 100 140" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"> <defs> <radialGradient id="rBg_@" cx="50%" cy="38%" r="65%"><stop offset="0" stop-color="#ffffff"/><stop offset=".6" stop-color="#f7f3ec"/><stop offset="1" stop-color="#e4ddd1"/></radialGradient> <radialGradient id="rFace_@" cx="50%" cy="62%" r="60%"><stop offset="0" stop-color="#f1e9dc"/><stop offset=".6" stop-color="#c9bfb1"/><stop offset="1" stop-color="#5b524a"/></radialGradient> <radialGradient id="rEye_@" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#000"/><stop offset=".7" stop-color="#1a1210" stop-opacity=".9"/><stop offset="1" stop-color="#3a302a" stop-opacity="0"/></radialGradient> <linearGradient id="rCoat_@" x1="0" x2="1"><stop offset="0" stop-color="#7a0f1c"/><stop offset=".35" stop-color="#1a0b0e"/><stop offset=".7" stop-color="#0b0607"/><stop offset="1" stop-color="#5a0a15"/></linearGradient> <linearGradient id="rLimb_@" x1="0" x2="1"><stop offset="0" stop-color="#8e1222"/><stop offset=".5" stop-color="#120809"/><stop offset="1" stop-color="#3d0710"/></linearGradient> <pattern id="rDia_@" width="6" height="8" patternUnits="userSpaceOnUse"><path d="M3 0 L6 4 L3 8 L0 4 Z" fill="#b3172a" opacity=".22"/></pattern> <filter id="rGrain_@" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="1.6" numOctaves="2" seed="4"/><feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 .22 0"/><feComposite in2="SourceGraphic" operator="in"/></filter> <filter id="rGlow_@"><feGaussianBlur stdDeviation=".6"/></filter> </defs> <rect width="100" height="140" fill="url(#rBg_@)"/> <rect x="3" y="3" width="94" height="134" rx="6" fill="none" stroke="#b3172a" stroke-width="1.2"/> <rect x="6" y="6" width="88" height="128" rx="4" fill="none" stroke="#b3172a" stroke-width=".35" opacity=".45"/> <g id="rIdx_@" fill="#c81c30" font-family="Georgia,Times New Roman,serif" font-weight="700" font-size="6.4" text-anchor="middle"> <text x="11" y="15">J</text><text x="11" y="21.5">O</text><text x="11" y="28">K</text><text x="11" y="34.5">E</text><text x="11" y="41">R</text> </g> <use href="#rIdx_@" transform="rotate(180 50 70)"/> <ellipse cx="50" cy="124" rx="20" ry="2.5" fill="#000" opacity=".25"/> <path d="M46 92 L43 121 L45.5 121.5 L49 93 Z" fill="url(#rLimb_@)"/> <path d="M52 93 L55.5 121.5 L58 121 L55 92 Z" fill="url(#rLimb_@)"/> <path d="M45.5 121.5 Q38 124 33 120.5 Q37 121 43 120.5 Z" fill="#0d0708" stroke="#8e1222" stroke-width=".4"/> <path d="M55.5 121.5 Q63 124 68 120.5 Q63 121 57.5 120.5 Z" fill="#0d0708" stroke="#8e1222" stroke-width=".4"/> <path d="M41 56 Q50 52 59 56 L62 80 L64.5 98 L57 95 L54 99 L50 95 L46 99 L43 95 L35.5 98 L38 80 Z" fill="url(#rCoat_@)"/> <path d="M41 56 Q50 52 59 56 L62 80 L64.5 98 L57 95 L54 99 L50 95 L46 99 L43 95 L35.5 98 L38 80 Z" fill="url(#rDia_@)"/> <path d="M50 56 L50 95" stroke="#000" stroke-width=".5" opacity=".6"/> <path d="M41 56 L38 80 L35.5 98" fill="none" stroke="#d0283c" stroke-width=".35" opacity=".8"/> <path d="M41.5 58 Q35 70 34 86" fill="none" stroke="url(#rLimb_@)" stroke-width="3" stroke-linecap="round"/> <path d="M34 86 q-1.2 4 -1.6 7.5 M34.6 86.4 q-.2 4.2 -.4 8 M35.3 86.4 q.6 3.8 .8 7.2 M33.4 85.8 q-2 2.4 -2.8 4.8" stroke="#d9cfc0" stroke-width=".7" fill="none" stroke-linecap="round"/> <path d="M58.5 58 Q67 64 68 52 Q68.5 46 66 42" fill="none" stroke="url(#rLimb_@)" stroke-width="3" stroke-linecap="round"/> <g transform="translate(66 36) rotate(14)"><rect x="-4" y="-6" width="8" height="11.5" rx=".8" fill="#e6dccb"/><rect x="-3.2" y="-5.2" width="6.4" height="9.9" rx=".5" fill="none" stroke="#b3172a" stroke-width=".3"/><path d="M0 -2.2 l2 2.6 l-2 2.6 l-2 -2.6 Z" fill="#b3172a"/></g> <path d="M65.5 42.5 q-1.8 -1.5 -2.4 -4.5 M66.4 42 q-.8 -2.4 -.6 -5.4 M67.2 42.2 q.4 -2.4 1 -4.8 M64.8 43.2 q-2.4 0 -3.4 -1.4" stroke="#d9cfc0" stroke-width=".7" fill="none" stroke-linecap="round"/> <path d="M39 57 L36 50 L42 54 L44 47.5 L47 53 L50 48 L53 53 L56 47.5 L58 54 L64 50 L61 57 Q50 60 39 57 Z" fill="#100809" stroke="#b3172a" stroke-width=".45"/> <path d="M43 40 Q43 52 50 54.5 Q57 52 57 40 Q57 31 50 31 Q43 31 43 40 Z" fill="url(#rFace_@)"/> <path d="M43.5 41 Q45 49 47 51" fill="none" stroke="#5b524a" stroke-width=".5" opacity=".7"/> <path d="M56.5 41 Q55 49 53 51" fill="none" stroke="#5b524a" stroke-width=".5" opacity=".7"/> <ellipse cx="46.6" cy="40.6" rx="2.6" ry="2" fill="url(#rEye_@)"/> <ellipse cx="53.4" cy="40.6" rx="2.6" ry="2" fill="url(#rEye_@)"/> <circle cx="47.2" cy="40.8" r=".7" fill="#ff2a40" filter="url(#rGlow_@)"/><circle cx="47.2" cy="40.8" r=".35" fill="#ffb3bc"/> <circle cx="54" cy="40.8" r=".7" fill="#ff2a40" filter="url(#rGlow_@)"/><circle cx="54" cy="40.8" r=".35" fill="#ffb3bc"/> <path d="M44 38 Q46.5 37.6 48.6 39.2 M56 38 Q53.5 37.6 51.4 39.2" stroke="#2a201c" stroke-width=".55" fill="none"/> <path d="M43.6 44.8 Q50 52.6 56.4 44.8 Q53.5 48.6 50 48.9 Q46.5 48.6 43.6 44.8 Z" fill="#0a0506"/> <path d="M44.6 45.9 Q50 51.3 55.4 45.9 Q53 47.9 50 48.1 Q47 47.9 44.6 45.9 Z" fill="#d8d0c2"/> <path d="M45.6 46.7 v1 M46.6 47.3 v1.1 M47.7 47.8 v1.1 M48.8 48 v1.1 M50 48.1 v1.1 M51.2 48 v1.1 M52.3 47.8 v1.1 M53.4 47.3 v1.1 M54.4 46.7 v1" stroke="#2a1d1a" stroke-width=".28"/> <path d="M45.2 49 Q50 51.4 54.8 49" stroke="#0a0506" stroke-width=".35" fill="none"/> <path d="M43.6 44.8 q-.9 -.4 -1.3 -1.4 M56.4 44.8 q.9 -.4 1.3 -1.4" stroke="#3a2f2a" stroke-width=".45" fill="none"/> <path d="M42.5 36 Q48 29 50 30 Q52 29 57.5 36 Q56 33 50 32.4 Q44 33 42.5 36 Z" fill="#0c0607"/> <path d="M43 35 Q36 30 33 22 Q31 17 27 19 Q31 19 31.5 25 Q33 32 42 37 Z" fill="#7d0e1b" stroke="#c81c30" stroke-width=".3"/> <path d="M47 32 Q46 22 50 14 Q53 9 56 12 Q52 12 52 20 Q52 26 53 32 Z" fill="#0d0708" stroke="#7d0e1b" stroke-width=".4"/> <path d="M57 35 Q64 30 67 22 Q69 17 73 19 Q69 19 68.5 25 Q67 32 58 37 Z" fill="#120809" stroke="#c81c30" stroke-width=".3"/> <circle cx="27" cy="19.3" r="1.3" fill="#6e6458"/><circle cx="56" cy="12" r="1.3" fill="#6e6458"/><circle cx="73" cy="19.3" r="1.3" fill="#6e6458"/> <rect width="100" height="140" filter="url(#rGrain_@)" opacity=".3"/> </svg>';
const jokerArt = () => JOKER_SVG.replace(/_@/g, '_' + (++jokerN));
function cardHTML(c, extra = '') {
  if (isJ(c)) return `<div class="card joker ${extra}" data-id="${c.id}">${jokerArt()}</div>`;
  return `<div class="card ${RED(c.s) ? 'red' : ''} ${extra}" data-id="${c.id}"><span class="c-idx">${RL(c.r)}<small>${SYM[c.s]}</small></span><span class="c-pip">${SYM[c.s]}</span></div>`;
}

/* ---------- rendering ---------- */
function sizeCards() {
  const w = Math.min(window.innerWidth, 1120);
  const base = Math.round(Math.max(46, Math.min(78, w * 0.11, window.innerHeight * 0.12)));
  const cw = Math.round(Math.max(base, Math.min(84, w * 0.14, window.innerHeight * 0.13))); // hand cards a bit bigger (fan)
  document.documentElement.style.setProperty('--cw', cw + 'px');
  // Wide, short screens (laptops): keep the table a normal oval, not a flat strip, and size the played cards
  // by the table's height too, so they stay on the felt instead of piling onto each other (Nov 20 2026)
  const tb = $('table'), th = tb ? tb.clientHeight : 0;
  if (tb) { tb.style.width = '100%'; tb.style.marginInline = 'auto'; tb.style.maxWidth = th ? Math.round(th * 1.9) + 'px' : ''; }
  let tw = base * (S && S.n === 8 ? 0.95 : S && S.n === 6 ? 1.05 : 1.15); // played cards in the middle (bigger since Nov 13)
  if (th) tw = Math.min(tw, th * (S && S.n > 4 ? 0.16 : 0.19));
  document.documentElement.style.setProperty('--tw', Math.round(Math.max(36, tw)) + 'px');
  document.documentElement.style.setProperty('--annS', th ? Math.min(1, Math.max(0.6, th / 480)).toFixed(2) : 1); // middle TRUMP card smaller on short tables
  return cw;
}
const sv = (t, one, many) => (teamName(t) === 'Opponents' ? many : one);
function scoreText() { const s = S.score || 0; return s > 0 ? `${teamName(0)} ${sv(0, 'leads', 'lead')} by ${s}` : s < 0 ? `${teamName(1)} ${sv(1, 'leads', 'lead')} by ${-s}` : 'Level'; }
function watchersSheet() {
  openModal('watchers', `<div class="eyebrow">Watching</div><div class="watch-list">${S.lobbyNames.map(x => `<div>👀 ${esc(x)}${(S.waiting || []).includes(x) ? ` <small class="wl-pos">waiting #${S.waiting.indexOf(x) + 1}</small>` : ''}</div>`).join('')}</div>
    <button class="primary" id="watchClose">Done</button>`);
  $('watchClose').onclick = closeModal;
}
function renderAway() {
  $('tblInvite').hidden = !(S && S.code && S.phase !== 'lobby');
  const seated = !!(S && me0() && S.phase === 'game');
  $('awayBtn').hidden = !seated || !!S.away;
  const cb = $('coachBtn'); cb.hidden = !(seated && S.coachable);
  if (!cb.hidden) { const onNow = !!(window.coachIsOn && coachIsOn()); cb.classList.toggle('on', onNow); cb.querySelector('.st').textContent = onNow ? 'ON' : 'OFF'; }
  $('awayBar').hidden = !seated || !S.away;
  if (seated && S.away) $('awayBar').innerHTML = `💤 You're away. ${S.paused ? 'The game is paused.' : 'A bot plays your turns.'} <button id="backBtn">I'm back</button>`;
  if ($('backBtn')) $('backBtn').onclick = () => send('away', false);
}
function renderHeader() {
  renderAway();
  const watching = S.phase !== 'lobby' && S.lobbyNames && S.lobbyNames.length ? `<button class="watchn" id="watchBtn">👀 ${S.lobbyNames.length}<span class="wl"> watching</span></button>` : '';
  const hn = !S.handNo ? '' : S.decider ? 'Decider hand' : S.limit ? `Hand ${S.handNo} of ${S.limit}` : `Hand ${S.handNo}`;
  $('handNo').innerHTML = `<span class="hn-t">${esc(S.handNo ? `${hn} · ${S.n} players` : `Table ${S.code} · ${S.n} players`)}</span>` + watching; // 👀 sits outside the cut-off text so small phones still show it
  $('handNo').title = watching ? 'Watching: ' + S.lobbyNames.join(', ') : '';
  if ($('watchBtn')) $('watchBtn').onclick = watchersSheet;
  if (modalKind === 'watchers') { if (watching) watchersSheet(); else closeModal(); }
  document.querySelector('.sbox.ta .sname').textContent = teamName(0);
  document.querySelector('.sbox.tb .sname').textContent = teamName(1);
  const score = S.score || 0, s = Math.max(-TARGET, Math.min(TARGET, score)), pos = 50 - s / TARGET * 50;
  $('tiltKnob').style.left = pos + '%';
  const f = $('tiltFill');
  if (s >= 0) { f.style.left = pos + '%'; f.style.width = (50 - pos) + '%'; f.style.background = 'var(--team-a)'; }
  else { f.style.left = '50%'; f.style.width = (pos - 50) + '%'; f.style.background = 'var(--team-b)'; }
  $('tiltText').textContent = scoreText();
  for (const [id, val, lead] of [['scoreA', Math.max(score, 0), score > 0], ['scoreB', Math.max(-score, 0), score < 0]]) {
    const el = $(id); if (el.textContent !== String(val)) { el.textContent = val; el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); setTimeout(() => el.classList.remove('bump'), 300); }
    el.parentElement.classList.toggle('lead', lead);
  }
  const c = $('contract');
  if (S.phase === 'lobby') c.innerHTML = `<div class="c1">Table ${esc(S.code)}</div><div class="c2">Waiting to start</div>`;
  else if (!S.bid) c.innerHTML = `<div class="c1">${S.gphase === 'bid' ? 'Bidding' : 'Dealing'}</div><div class="c2">${S.khul ? 'Khul · opens at 8' : `Round ${S.round || 1} of 3`}</div>`;
  else {
    const bt = S.bid.seat % 2;
    const ts = S.trump ? `<span class="tpill ${RED(S.trump) ? 'red' : ''}"><span class="tsuit">${SYM[S.trump]}</span>${SNAME[S.trump]}</span>` : '';
    const line2 = S.gphase === 'play' || S.gphase === 'done'
      ? `${teamName(bt)} need ${need()}${S.bid.value === 6 ? ' (bid 6)' : ''}`
      : S.khul ? `Khul · ${pnShort(S.bid.seat)}` : `Round ${S.round} of 3 · ${pnShort(S.bid.seat)}`;
    c.innerHTML = `<div class="c1">Bid ${S.bid.value} ${ts}</div><div class="c2">${line2}</div>`;
  }
  const wm = $('watermark'); wm.textContent = S.trump ? SYM[S.trump] : ''; wm.className = 'watermark' + (S.trump && RED(S.trump) ? ' red' : '');
}
function renderSeats() {
  let html = '';
  for (let i = 0; i < S.n; i++) {
    const p = S.seats[i], pos = seatPos(i), t = tcls(i);
    let chips = '';
    if (S.phase !== 'lobby') {
      if (i === S.dealer) chips += `<span class="chip dealer"><span class="long">Dealer</span><span class="short">D</span></span>`;
      if (S.bid && S.bid.seat === i) chips += `<span class="chip holder ${t}">Bid ${S.bid.value}${S.trump ? ' ' + SYM[S.trump] : ''}</span>`;
      else if (S.gphase === 'bid' && S.acts && S.acts[i] !== undefined) chips += S.acts[i] === 'Pass' ? `<span class="chip pass">Pass</span>` : S.acts[i] === 'Watch' ? `<span class="chip pass">👀 Watching</span>` : `<span class="chip bid">${S.acts[i]}</span>`;
      if (S.gphase === 'play' || S.gphase === 'done') chips += `<span class="chip tricks">${S.tricks[i]} won</span>`;
    }
    const cnt = S.counts ? S.counts[i] : 0;
    const backs = ''; // card counts removed: not needed
    const tag = (p.bot ? '<span class="tag-bot">BOT</span>' : (!p.connected ? '<span class="tag-bot">AWAY</span>' : ''))
      + (p.lvl ? `<span class="lvl-badge" title="Level ${p.lvl}">${p.lvl}</span>` : '')
      + (p.voice ? `<span class="vmic" title="${p.voice.muted ? 'Mic off' : 'In voice chat'}">${p.voice.muted ? '🔇' : '🎙'}</span>` : '');
    const active = S.active === i && S.phase === 'game';
    const myPick = active && i !== 0 && S.ask && S.ask.open; // Khul: my turn to play the partner's open cards
    const theirPick = active && i === 0 && me0() && S.open && S.open.seat === 0 && S.bid; // Khul: my cards are open, the bid winner plays them
    // Watching: a Sit button right under each bot seat (manager, Nov 21 2026; was a list of names at the bottom)
    const sit = !me0() && p.bot && !S.dup && !S.noSit && (S.phase === 'game' || S.phase === 'over') && (S.lockTeam == null || p.real % 2 === S.lockTeam) ? `<button class="sit-btn" data-take="${p.real}">Sit</button>` : '';
    const tmr = active && deadlineAt ? `<span class="tmr" data-tmr><i></i></span>` : '';
    const talking = p.voice && !p.voice.muted && (talkers.has(p.voice.sid) || (i === 0 && me0() && V.talking));
    const bidding = active && (S.gphase === 'bid' || S.gphase === 'trump');
    const spot = S.bid && S.bid.seat === i && S.gphase === 'play';
    const pic = p.av ? avatarHTML({ name: p.name, av: p.av }, 's-av', t) : '<span class="dot"></span>';
    {
      // Small round picture with the name only. Tap it for details.
      let badge = '';
      if (S.phase !== 'lobby') {
        if (S.bid && S.bid.seat === i) badge = `<span class="cb holder ${t}">${S.bid.value}${S.trump ? SYM[S.trump] : ''}</span>`;
        else if (S.gphase === 'bid' && S.acts && S.acts[i] !== undefined) badge = S.acts[i] === 'Pass' ? `<span class="cb pass">–</span>` : S.acts[i] === 'Watch' ? `<span class="cb pass">👀</span>` : `<span class="cb bid">${S.acts[i]}</span>`;
      }
      const won = (S.gphase === 'play' || S.gphase === 'done') && S.tricks[i] ? `<span class="cb won">${S.tricks[i]}</span>` : '';
      const dealer = S.phase !== 'lobby' && i === S.dealer ? `<span class="cb dealer">D</span>` : '';
      const who = p.bot ? `<span class="cb who" title="Bot">🤖</span>` : !p.connected ? `<span class="cb who away" title="Away">💤</span>` : '';
      const face = p.av ? avatarHTML({ name: p.name, av: p.av }, 'c-av', t) : `<span class="avatar c-av">${esc((i === 0 && me0() ? 'You' : p.name)[0].toUpperCase())}</span>`;
      html += `<div class="seat compact ${t} ${active ? 'active' : ''} ${bidding ? 'bidding' : ''} ${spot ? 'spot' : ''} ${talking ? 'speaking' : ''} ${!p.bot && !p.connected ? 'offline' : ''}" data-seat="${i}" data-real="${p.real}" style="left:${pos.x}%;top:${pos.y}%">${spot ? '<span class="spot-light"></span>' : ''}<span class="c-face">${face}${badge}${dealer}${won}${who}</span><span class="c-name">${esc(i === 0 && me0() ? 'You' : p.name)}</span>${sit}${tmr}${active ? `<span class="turn-bub ${((i === 0 && me0()) || myPick) && !theirPick ? 'mine' : ''}">${theirPick ? `${esc(nm(S.bid.seat))} picks` : i === 0 && me0() ? 'Your turn' : myPick ? 'Your pick' : bidding ? 'Bidding…' : 'Playing…'}</span>` : ''}</div>`;
      continue;
    }
    html += `<div class="seat ${t} ${active ? 'active' : ''} ${bidding ? 'bidding' : ''} ${spot ? 'spot' : ''} ${talking ? 'speaking' : ''} ${!p.bot && !p.connected ? 'offline' : ''}" data-seat="${i}" data-real="${p.real}" style="left:${pos.x}%;top:${pos.y}%;transform-origin:${pos.x < 30 ? 'left' : pos.x > 70 ? 'right' : 'center'} ${pos.y < 30 ? 'top' : pos.y > 70 ? 'bottom' : 'center'}">${spot ? '<span class="spot-light"></span>' : ''}<div class="s-name">${pic}${esc(i === 0 && me0() ? 'You' : p.name)}${tag}${backs ? ' ' : ''}${backs}</div><span class="s-role">${teamTag(i)}</span><div class="s-row">${chips}</div>${sit}${tmr}</div>`;
  }
  $('seats').innerHTML = html;
  tickTimers();
}
function renderHand() {
  const el = $('hand');
  if (!me0()) {
    el.innerHTML = ''; el.style.height = 'auto';
    if (S.phase === 'game' || S.phase === 'over') {
      const open = S.seats.map((p, i) => ({ p, i })).filter(x => x.p.bot && (S.lockTeam == null || x.p.real % 2 === S.lockTeam));
      if (S.noSit) { el.innerHTML = '<div class="watchbar">You\'re watching. Khul is for expert players: unlock Joker mode to play it.</div>'; return; }
      if (S.dup) { el.innerHTML = `<div class="watchbar"><b>${esc(S.dup.name)}</b> is away. Is that you? <button id="dupClaim">Yes, play here</button></div>`; $('dupClaim').onclick = () => send('claim'); return; }
      const wl = S.phase === 'game' && !open.length ? (S.myWait ? ` You sit on the first free seat (#${S.myWait} in line). <button id="waitBtn" data-w="0">Cancel</button>` : ` <button id="waitBtn" data-w="1">Sit on first available seat</button>`) : '';
      el.innerHTML = `<div class="watchbar">You're watching.${open.length ? ' Tap <b>Sit</b> under a bot to play.' : ''}${wl}</div>`;
      if ($('waitBtn')) $('waitBtn').onclick = e => send('wait', e.currentTarget.dataset.w === '1');
    }
    return;
  }
  el.style.height = '';
  const hand = sortHand(S.hand || []), cw = sizeCards();
  const W = el.clientWidth, k = hand.length;
  // Fan: cards tilt out from the middle and the outer ones sit a little lower, like cards held in a hand
  const mid = (k - 1) / 2, tilt = k > 1 ? Math.min(3, 26 / (k - 1)) : 0, drop = Math.min(12, cw * 0.2);
  const pad = Math.ceil(cw * 1.4 * Math.sin(mid * tilt * Math.PI / 180)) + 2; // room for the tilted outer cards
  const step = k > 1 ? Math.min(cw + 6, (W - 2 * pad - cw) / (k - 1)) : 0;
  const start = (W - (cw + step * (k - 1))) / 2;
  const fan = i => { const t = mid ? (i - mid) / mid : 0; return `rotate:${((i - mid) * tilt).toFixed(1)}deg;translate:0 ${(t * t * drop).toFixed(1)}px;`; };
  const legal = S.ask && S.ask.kind === 'play' ? new Set(S.ask.legal) : null;
  el.classList.toggle('playing', !!legal);
  el.innerHTML = hand.map((c, i) => {
    const isNew = newIds && newIds.has(c.id);
    const auto = legal && S.ask.auto === c.id && selected == null; // auto-play: this card goes by itself (only I see it)
    const dec = S.ask && S.ask.declare && S.ask.declare.cards.includes(c.id); // Declare: the cards that win
    const cls = [legal && legal.has(c.id) ? 'legal' : '', selected === c.id ? 'sel' : '', auto ? 'auto' : '', isNew ? 'in' : '', dec ? 'dec-card' : ''].join(' ');
    return cardHTML(c, cls).replace('class="card', 'style="' + fan(i) + 'left:' + (start + i * step) + 'px;animation-delay:' + (isNew ? (slowDeal() ? newIds.get(c.id) * 300 : i * 25) : 0) + 'ms;z-index:' + i + '" class="card');
  }).join('') + openTag();
  newIds = null;
}
// Khul: a line over the bottom cards when they are the partner's open cards, or when my own cards are open
function openTag() {
  if (!S.open) return '';
  if (S.ask && S.ask.open) return S.ask.auto != null && selected == null ? `<div class="open-tag">Auto: ${esc(nm(S.open.seat))}'s ${(S.ask.legal || []).length === 1 ? 'only' : 'lowest'} card plays by itself</div>` : `<div class="open-tag pick">Your pick: tap ${esc(nm(S.open.seat))}'s cards at the top</div>`;
  if (S.open.seat === 0 && me0()) return `<div class="open-tag">Your cards are open · ${esc(nm(S.bid.seat))} plays them</div>`;
  return '';
}
// Khul: the open hand next to its seat, by suit (A K 9 …), for everyone to see
function renderOpen() {
  const el = $('openHand'); if (!el) return;
  const o = S.open;
  if (!o || (o.seat === 0 && me0()) || !o.hand.length || S.phase !== 'game') { el.hidden = true; return; }
  const hand = sortHand(o.hand), rows = [];
  for (const c of hand) { const k = isJ(c) ? 'J' : c.s; let r = rows.find(x => x.k === k); if (!r) rows.push(r = { k, cards: [] }); r.cards.push(c); }
  // My pick (bid winner): the box gets bigger and its cards can be tapped (twice on phones, like the hand)
  const pick = !!(S.ask && S.ask.open), legal = pick ? new Set(S.ask.legal) : null;
  const auto = pick && S.ask.auto != null && selected == null; // auto-play: the open hand's obvious card goes by itself
  const one = c => { const cls = ['oh-c', legal ? (legal.has(c.id) ? 'legal' : 'dim') : '', selected === c.id ? 'sel' : '', auto && S.ask.auto === c.id ? 'auto' : '', S.ask && S.ask.declare && S.ask.declare.cards.includes(c.id) ? 'dec-card' : ''].join(' ');
    const face = isJ(c) ? '🃏' : RL(c.r);
    return pick ? `<button class="${cls}" data-id="${c.id}">${face}</button>` : `<span class="${cls}">${face}</span>`; };
  el.classList.toggle('pick', pick);
  el.innerHTML = `<div class="oh-head">${auto ? 'Auto · plays by itself' : pick ? 'Your pick · tap to play' : 'Open'}</div>` + rows.map(r => r.k === 'J' ? `<div class="oh-row">${r.cards.map(one).join('')}</div>`
    : `<div class="oh-row"><b class="oh-s ${RED(r.k) ? 'red' : ''}">${SYM[r.k]}</b>${r.cards.map(one).join('')}</div>`).join('');
  el.hidden = false;
  // Place it beside the seat: right of a top seat, under a side seat; kept inside the table
  const T = $('table'), tw = T.clientWidth, th = T.clientHeight, p = seatPos(o.seat), cx = p.x / 100 * tw, cy = p.y / 100 * th;
  const bw = el.offsetWidth, bh = el.offsetHeight;
  let x, y;
  if (p.y < 30) { x = cx + 30; y = cy - bh / 2 + 6; } else { x = cx - bw / 2; y = cy + 34; }
  x = Math.max(4, Math.min(tw - bw - 4, x)); y = Math.max(4, Math.min(th - bh - 4, y));
  el.style.left = x + 'px'; el.style.top = y + 'px';
}
// Joker lights (Dec 17 2026): a lit joker on the table for each joker in the deck; when one is played its light goes off
let prevJUsed = null;
function renderJokers() {
  const el = $('jLights'), J = S.joker && S.phase !== 'lobby' ? S.jokers : null;
  el.hidden = !J; if (!J) { prevJUsed = null; return; }
  if (el.children.length !== J.total) el.innerHTML = Array.from({ length: J.total }, () => `<span class="jl"><span class="jc">${jokerArt()}</span><i class="lamp"></i></span>`).join('');
  [...el.children].forEach((x, i) => { // lit jokers first, used ones after them
    const off = i >= J.total - J.used;
    if (off && !x.classList.contains('off') && prevJUsed != null && J.used > prevJUsed) { x.classList.add('flick'); setTimeout(() => x.classList.remove('flick'), 800); }
    x.classList.toggle('off', off);
  });
  el.setAttribute('aria-label', `Jokers left: ${J.total - J.used} of ${J.total}`);
  prevJUsed = J.used;
  placeJokers(el);
}
// The joker lights sit in the middle of the table, just above the trick score (manager, Dec 17 2026).
// Smaller jokers when the played cards around the middle would touch them. Worked out once per screen size.
let jKey = '';
function placeJokers(el) {
  const T = $('table'), W = T.clientWidth, H = T.clientHeight;
  const key = [W, H, S.n, el.children.length].join(':');
  if (key === jKey) return;
  jKey = key;
  const cw = parseFloat(getComputedStyle(T).getPropertyValue('--tw')) || 52, cards = [];
  for (let i = 0; i < S.n; i++) { const p = trickPos(i), x = p.x / 100 * W, y = p.y / 100 * H; cards.push({ l: x - cw / 2, t: y - cw * 0.7, r: x + cw / 2, b: y + cw * 0.7 }); }
  const above = H / 2 - 23 - 6; // the trick score is ~46px tall, centred on the table
  let p = null;
  for (const size of ['', 'small', 'tiny']) {
    el.classList.remove('small', 'tiny'); if (size) el.classList.add(size);
    const bw = el.offsetWidth, bh = el.offsetHeight, x = W / 2 - bw / 2, y = Math.max(2, above - bh);
    p = { x, y };
    if (cards.every(r => x + bw <= r.l || x >= r.r || y + bh <= r.t || y >= r.b)) break; // clear of the played cards
  }
  el.style.left = p.x + 'px'; el.style.top = p.y + 'px';
}
let prevTW = null;
function renderTricks() {
  const el = $('tboard');
  // Tricks on the table: our team big in orange (won/needed), opponents small in blue
  const ts = $('tscore'); if (ts) { const on = S.bid && (S.gphase === 'play' || S.gphase === 'done'); ts.hidden = !on; if (on) { const bt0 = S.bid.seat % 2, rq = need(), tg = [0, 0]; tg[bt0] = rq; tg[1 - bt0] = 14 - rq;
    ts.innerHTML = `<span class="tk-us">${S.tricksWon[0]}<small>/${tg[0]}</small></span><span class="tk-them">${S.tricksWon[1]}<small>/${tg[1]}</small></span>`; } }
  if (!S.bid || !(S.gphase === 'play' || S.gphase === 'done')) { el.hidden = true; prevTW = null; return; }
  el.hidden = false;
  const bt = S.bid.seat % 2, req = need(), target = [0, 0]; target[bt] = req; target[1 - bt] = 14 - req;
  el.innerHTML = [0, 1].map(t => {
    const n = S.tricksWon[t], tgt = target[t];
    const pips = Array.from({ length: tgt }, (_, i) => `<span class="pip ${i < n ? 'on' : ''}"></span>`).join('');
    return `<div class="tb-team ${t === 0 ? 'ta' : 'tb'} ${prevTW && prevTW[t] !== n ? 'bump' : ''}"><span class="dot"></span><span class="tb-lbl">${teamName(t)}</span><span class="tb-num">${n}<small>/${tgt}</small></span><span class="pips">${pips}</span></div>`;
  }).join('');
  prevTW = S.tricksWon.slice();
}
function colourNames(t) {
  let out = esc(t);
  if (!S || !S.seats) return out;
  const map = {}; S.seats.forEach((p, i) => { map[i === 0 && me0() ? 'You' : p.name] = tcls(i); });
  const keys = Object.keys(map).map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length);
  if (!keys.length) return out;
  const re = new RegExp('\\b(' + keys.join('|') + ')\\b', 'g');
  return out.replace(re, m => `<span class="pn ${map[m]}">${m}</span>`);
}
function renderStatus() {
  if (S.phase === 'lobby') { $('stMain').textContent = 'Waiting for the host to start'; $('stLog').textContent = ''; return; }
  $('stMain').innerHTML = colourNames(S.main || '');
  $('stLog').innerHTML = (S.log || []).map(colourNames).join('  ·  ');
}
function renderTrickCards() {
  const box = $('trick');
  const trick = S.trick || [];
  const existing = [...box.querySelectorAll('.tcard')];
  if (!trick.length) {
    if (existing.length && sweepTo != null) {
      const wp = seatPos(sweepTo); sweepTo = null;
      existing.forEach(e => { e.style.left = wp.x + '%'; e.style.top = wp.y + '%'; e.classList.add('gone'); });
      setTimeout(() => existing.forEach(e => e.remove()), 380);
    } else existing.forEach(e => e.remove());
    return;
  }
  const have = new Set(existing.map(e => e.dataset.key));
  const want = new Set(trick.map(t => t.seat + '-' + t.card.id));
  existing.forEach(e => { if (!want.has(e.dataset.key)) e.remove(); });
  trick.forEach((t, idx) => {
    const key = t.seat + '-' + t.card.id;
    if (have.has(key)) { const e = box.querySelector(`[data-key="${key}"]`); const to = trickPos(t.seat); e.style.left = to.x + '%'; e.style.top = to.y + '%'; return; }
    const from = seatPos(t.seat), to = trickPos(t.seat);
    const wrap = document.createElement('div'); wrap.innerHTML = cardHTML(t.card, 'tcard');
    const el = wrap.firstChild; el.style.left = from.x + '%'; el.style.top = from.y + '%'; el.style.zIndex = idx + 1;
    el.dataset.seat = t.seat; el.dataset.key = key; box.appendChild(el);
    requestAnimationFrame(() => requestAnimationFrame(() => { el.style.left = to.x + '%'; el.style.top = to.y + '%'; }));
  });
}

/* ---------- panels ---------- */
function showPanel(title, html, onClick) {
  $('panelTitle').textContent = title; $('panelBody').innerHTML = html;
  $('panelBody').onclick = onClick; $('panel').hidden = false;
  const f = $('panelBody').querySelector('button'); if (f && !coarse) f.focus({ preventScroll: true });
}
function hidePanel() { $('panel').hidden = true; $('panelBody').onclick = null; }
function bidHistoryHTML() {
  const bids = (S.hist || []).filter(h => h.v); // only bids and raises, not passes
  if (!bids.length) return '';
  let out = '<div class="hist">';
  for (let r = 1; r <= 3; r++) {
    const rows = bids.filter(h => h.r === r); if (!rows.length) continue;
    out += `<div class="hist-row"><span class="hist-r">Round ${r}</span>`;
    out += rows.map(h => `<span class="hb">${pnShort(h.seat)} <b>${h.v}</b>${h.forced ? ' (forced)' : ''}</span>`).join('');
    const t = S.roundTrump && S.roundTrump[r];
    if (t) out += `<span class="hb trump ${RED(t.s) ? 'red' : ''}">${SYM[t.s]} ${SNAME[t.s]} · ${t.v} by ${pnShort(t.seat)}</span>`;
    out += '</div>';
  }
  return out + '</div>';
}
function renderAsk() {
  const a = S.ask;
  const key = a ? a.kind + ':' + (S.round || 0) + ':' + (S.hist ? S.hist.length : 0) + ':' + (S.trick ? S.trick.length : 0) : '';
  if (key && key !== lastAskKey && a.auto == null) { sfx('turn'); if (!document.hidden && navigator.vibrate) try { navigator.vibrate(150); } catch (e) {} }
  lastAskKey = key;
  if (!a || a.kind === 'play') { hidePanel(); return; }
  const timer = `<div class="ptimer" data-tmr><i></i></div>`;
  if (a.kind === 'bid') {
    const sub = a.khul ? (a.noPass ? 'You open the bidding. Khul starts at 8, no pass.' : `Highest: <b>${S.bid.value}</b> by ${pn(S.bid.seat)}. Bid higher or pass.`)
      : `${S.bid ? `Highest: <b>${S.bid.value}</b> by ${pn(S.bid.seat)}${S.trump ? ` · trump so far <b>${SNAME[S.trump]}</b>` : ''}` : 'No bids yet. Minimum is 6.'}${a.round === 1 ? ' Round 1 max is 7.' : ''}`;
    let html = timer + `<div class="panel-sub">${sub}</div>` + (a.khul ? '' : bidHistoryHTML());
    if (a.options.length) html += '<div class="bid-grid">' + a.options.map(v => `<button class="chip-btn" data-v="${v}">${v}</button>`).join('') + '</div>';
    if (!a.noPass) html += `<button class="pass-btn" data-v="0">Pass</button>`;
    showPanel(a.khul ? 'Khul · Your bid' : `Round ${a.round} · Your bid`, html, e => {
      const b = e.target.closest('button[data-v]'); if (!b) return;
      hidePanel(); send('act', { kind: 'bid', value: +b.dataset.v || null });
    });
  } else if (a.kind === 'trump') {
    const cnt = {}; SUITS.forEach(s => cnt[s] = (S.hand || []).filter(c => c.s === s).length);
    const html = timer + `<div class="panel-sub">${a.current ? `Trump is ${SYM[a.current]} ${SNAME[a.current]}. Keep it or change it.` : S.khul ? 'Pick the trump suit. Then your partner opens their cards for you.' : 'Pick the trump suit.'}</div><div class="suit-grid">` +
      SUITS.map(s => `<button class="suit-btn ${RED(s) ? 'red' : ''} ${a.current === s ? 'current' : ''}" data-s="${s}"><span class="big">${SYM[s]}</span><span>${SNAME[s]}</span><span class="cnt">${cnt[s]} in hand</span></button>`).join('') + '</div>';
    showPanel(`You hold the bid at ${a.bid}`, html, e => {
      const b = e.target.closest('button[data-s]'); if (!b) return;
      hidePanel(); send('act', { kind: 'trump', value: b.dataset.s });
    });
  } else if (a.kind === 'go') { // Khul: after a clean sweep, go on for all 13 or end the hand
    const html = timer + `<div class="panel-sub">You made your bid without losing a trick. Your ${a.pts} points are safe either way.</div>
      <div class="go-grid"><button class="chip-btn go-btn" data-go="1">▶ Go for all 13<small>52 points if you win all ${a.left} left</small></button>
      <button class="pass-btn" data-go="0">End the hand<small>take ${a.pts} points now</small></button></div>`;
    showPanel('Clean sweep!', html, e => {
      const b = e.target.closest('button[data-go]'); if (!b) return;
      hidePanel(); send('act', { kind: 'go', value: +b.dataset.go });
    });
  }
  tickTimers();
}
function myTurnText() {
  const a = S.ask; if (!a || a.kind !== 'play') return null;
  const hand = myCards(), tip = coarse ? ' Tap a card twice to play.' : '', who = a.open ? 'Partner\'s' : 'Your';
  if (!S.leadSuit) return (hand.some(isJ) ? `${who} lead. Any card except the joker.` : `${who} lead. Play any card.`) + tip;
  if (hand.some(c => c.s === S.leadSuit)) return `${who} turn. Follow ${SYM[S.leadSuit]}.` + tip;
  return `${who} turn. No ${SYM[S.leadSuit]}, play any card.` + tip;
}
// Khul: on the open hand's turn, the bid winner plays it from the bottom strip
const myCards = () => (S.ask && S.ask.open && S.open ? S.open.hand : S.hand) || [];

/* ---------- Declare victory / Game decided (Dec 19 2026) ---------- */
const cardTxt = cs => cs.map(c => `<bdi>${RL(c.r)}${SYM[c.s] || ''}</bdi>`).join(' ');
const DECL_KIND = { made: 'Bid made', sweep: 'Clean sweep: double points', whitewash: 'Whitewash: 4× points', broken: 'Bid broken: double points', all13: 'All 13 tricks: 52 points' };
const GD_HOW = { sweep: 'a clean sweep', made: 'making the bid', whitewash: 'a whitewash', broken: 'breaking the bid', all13: 'all 13 tricks' };
let declKey = '';
function voteBits(D, waitWord, autoWord) {
  const left = Math.ceil((D.left || 0) / 1000);
  const bar = `<div class="bar"><i data-vt="${Date.now() + (D.left || 0)}" data-vtot="${D.total || 10000}"></i></div>`;
  if (D.mine) return `<div class="btns">${D.btns}</div><div class="note">${autoWord} in <b data-vs="${Date.now() + (D.left || 0)}">${left}</b>s</div>${bar}`;
  const waiting = D.need.filter(x => !x.yes);
  if (!D.need.length || !waiting.length) return '';
  return `<div class="who">${D.need.map(x => `<span class="${x.yes ? 'ok' : ''}">${x.yes ? '✓' : '⏳'} ${esc(x.seat === 0 && me0() ? 'You' : x.name)}</span>`).join('')}</div>
    <div class="note">Waiting for ${esc(waiting.map(x => (x.seat === 0 && me0() ? 'you' : x.name)).join(', '))} ${waitWord}</div>${bar}`;
}
function renderDecl() {
  const bar = $('declBar'), box = $('declBox'); if (!bar || !box) return;
  // My turn to lead and my cards surely win: the Declare button (only I see it)
  const off = S.ask && S.ask.kind === 'play' && S.ask.declare && !S.decl && !S.gd ? S.ask.declare : null;
  if (off) {
    const cards = off.cards.map(id => (S.hand || []).concat(S.open ? S.open.hand : []).find(c => c.id === id)).filter(Boolean); // Khul: from both hands
    const html = `<div class="dec-why">Your ${cardTxt(cards.length ? cards : [])} win the ${off.k} tricks you still need</div>
      <button class="dec-btn" id="decBtn"><span class="ico">🏆</span><span>Declare<small>Baqi sab hamare</small></span></button>`;
    if (bar.dataset.k !== html) { bar.innerHTML = html; bar.dataset.k = html; $('decBtn').onclick = () => { bar.hidden = true; send('act', { kind: 'play', value: -1 }); }; }
    bar.hidden = false;
  } else { bar.hidden = true; bar.dataset.k = ''; }
  // The box everyone sees
  const D = S.decl, G = S.gd;
  if (!D && !G) { box.hidden = true; declKey = ''; return; }
  let html;
  if (D) {
    const you = D.seat === 0 && me0(), who = esc(nm(D.seat));
    const cards = D.cards.map(c => cardHTML(c)).join('');
    let status;
    if (D.no) status = `<div class="res bad">${esc(D.no)} didn't allow it. Play on</div>`;
    else if (D.ok) status = '<div class="res">✓ Allowed</div>';
    else status = voteBits({ ...D, btns: '<button class="yes" data-vote="1">✓ Allow</button><button class="no" data-vote="0">Don\'t allow</button>' }, 'to allow', 'Allowed by itself') || '<div class="res">✓ Allowed</div>';
    html = `<div class="eye">🏆 ${you ? 'You declared' : `${who} declares victory`}</div><h3>Baqi sab hamare</h3>
      <div class="sub">${you ? `These cards win the ${D.k} tricks your team still needs` : `These cards win the ${D.k} tricks ${esc(teamName(D.team).toLowerCase())} still need, whatever anyone holds`}</div>
      <div class="row" style="--cw:${Math.min(60, Math.floor(290 / Math.max(1, D.cards.length)) - 6)}px">${cards}</div><div class="kind">${DECL_KIND[D.kind] || ''}</div>${status}`;
  } else {
    const L = G.lead, T = 1 - L;
    const head = S.spectator ? `${teamName(L)} ${sv(L, 'wins', 'win')} this game` : L === 0 ? 'Your team wins this game' : 'Opponents win this game';
    let status;
    if (G.no) status = `<div class="res bad">${esc(G.no)} wants to keep playing</div>`;
    else status = voteBits({ ...G, btns: '<button class="yes" data-vote="1">End game</button><button class="no" data-vote="0">Keep playing</button>' }, 'to agree', 'Ends by itself') || '<div class="res">Ending the game</div>';
    html = `<div class="eye">🏁 Game decided</div><h3>${head}</h3>
      <div class="sub">Last hand. ${esc(teamName(T))} ${sv(T, 'is', 'are')} ${G.d} behind.<br>Even ${GD_HOW[G.how] || 'the best result'} (bid ${G.v}) gives only ${G.max}.</div>${status}`;
  }
  const cmp = html.replace(/data-v[ts]="\d+"/g, ''); // the countdown keeps running on the same box
  if (cmp !== declKey) {
    const fresh = !declKey; declKey = cmp; box.innerHTML = html;
    if (fresh && (D || G) && (D ? D.mine : G.mine)) { sfx('turn'); if (navigator.vibrate) try { navigator.vibrate(150); } catch (e) {} }
  }
  box.hidden = false;
  tickTimers();
}
document.addEventListener('click', e => {
  const b = e.target.closest && e.target.closest('#declBox [data-vote]'); if (!b) return;
  b.parentElement.querySelectorAll('button').forEach(x => { x.disabled = true; });
  send('vote', { yes: b.dataset.vote === '1' });
});

/* ---------- timers ---------- */
function tickTimers() {
  const left = deadlineAt ? Math.max(0, deadlineAt - Date.now()) : 0;
  const frac = deadlineTotal ? left / deadlineTotal : 0;
  document.querySelectorAll('[data-tmr]').forEach(el => {
    const i = el.querySelector('i'); if (i) i.style.transform = `scaleX(${frac})`;
    el.classList.toggle('low', left < 5000);
  });
  document.querySelectorAll('[data-vt]').forEach(el => { const l = Math.max(0, +el.dataset.vt - Date.now()); el.style.transform = `scaleX(${l / (+el.dataset.vtot || 10000)})`; });
  document.querySelectorAll('[data-vs]').forEach(el => { el.textContent = Math.ceil(Math.max(0, +el.dataset.vs - Date.now()) / 1000); });
  const cd = document.querySelector('[data-countdown]');
  if (cd && S && S.result) { const ms = Math.max(0, resultAt - Date.now()); cd.textContent = Math.ceil(ms / 1000); }
}
setInterval(tickTimers, 250);
let resultAt = 0;

/* ---------- modals ---------- */
function openModal(kind, html) { modalKind = kind; $('sheet').innerHTML = html; $('modal').hidden = false; }
function closeModal() { modalKind = null; $('modal').hidden = true; }

/* ---------- welcome screen ---------- */
let pushHomeTried = false; // notifications asked on the home screen this session (pushAskHome)
// Update popup (appUpdateCheck): APP_LATEST = the Play version code of the newest app, set ONLY once Play shows that release
// live, else "Update" opens a Play page with nothing to update. 0 = off. APP_NEW = one line of what's new, English and Urdu.
const APP_LATEST = 26;
const APP_NEW = ['Get a notification when friends invite you to play', 'دوست کھیلنے بلائیں تو نوٹیفیکیشن ملے گا'];
let updTried = false;
function homeScreen(err) { welcomeScreen(err); }
function welcomeScreen(err) {
  closeModal();
  let w = $('welcome');
  if (!w) { w = document.createElement('div'); w.id = 'welcome'; w.className = 'welcome'; document.body.appendChild(w); }
  const faces = [0, 1, 2, 6, 5, 9, 3, 4].map((a, i) => `<img src="/avatars/${a}.svg" alt="" style="--i:${i}">`).join('');
  const firstTime = !store.get('rb-tut-seen');
  // Very first open (no name, no game, not signed in): one big button straight into the coached practice game
  if (isBeginner() && !tableCode) {
    w.innerHTML = `<div class="wtop"><div id="wChip"></div></div><div class="whero first">
        <div class="wfaces">${faces}</div>
        <h1 class="wlogo">Patta<em>·</em>Party</h1>
        <p class="wtag">Rung, the card game you know</p>
      </div>
      <div class="wmenu first">
        <button class="primary big-start" id="wStart">▶ Start playing<small>کھیلنا شروع کریں</small></button>
        <p class="first-note">${store.get('rb-first') === 'done' ? `Play ${handsToGo('ch')} to unlock all games.` : 'A friendly coach shows you what to tap.'}</p>
        <button class="secondary" id="wFriends">👥 Play with friends</button>
        <button class="linkbtn" id="wKnow">I have played before</button>
        <div class="err" id="wErr">${err ? esc(err) : ''}</div>
      </div>`;
    w.hidden = false;
    $('wStart').onclick = () => { ac(); if ($('wStart').disabled) return; $('wStart').disabled = true; pushAsk(startFirstGame); }; // notifications first, then the game
    $('wFriends').onclick = () => createSheet(false);
    $('wKnow').onclick = () => { store.set('rb-started', '1'); store.set('rb-first', 'done'); setSkill(1); welcomeScreen(); };
    renderChip();
    appUpdateCheck(); pushAskHome(); // the update popup comes first; the notification card waits if it is open
    return;
  }
  w.innerHTML = `<div class="wtop"><div id="wChip"></div></div>
    <div class="whero">
      <div class="wfaces">${faces}</div>
      <h1 class="wlogo">Patta<em>·</em>Party</h1>
      <p class="wtag">The Trump Card Game with a Joker Twist</p>
      <p class="wtag2">Bidding Rung for 4, 6 or 8 players</p>
    </div>
    <div class="wmenu">
      ${firstTime ? '<div class="tut-banner"><b>New to Patta Party?</b><span>Learn the rules in 2 minutes with a hands-on tutorial.</span></div>' : ''}
      <button class="primary" id="wPlay">Play with friends</button>
      <button class="secondary" id="wPractice">Practice with bots</button>
      <div class="wrow"><button class="secondary" id="wJoin">Join with a code</button><button class="secondary" id="wTut">${firstTime ? 'Tutorial' : 'How to play'}</button></div>
      <div class="wrow"><button class="secondary" id="wLb">🏆 Leaderboard</button><button class="secondary" id="wGames">🎬 My last games</button></div>
      <div id="wRooms" class="wrooms"></div>
      ${ANDROID_WEB ? `<a class="get-app" href="${playUrl('home')}" target="_blank" rel="noopener"><span class="ga-ico">▶</span><span><b>Get the Patta Party app</b><small>Free on Google Play · invite links open in the app</small></span></a>` : ''}
      <div class="err" id="wErr">${err ? esc(err) : ''}</div>
      <div class="wlegal"><a href="/privacy">Privacy Policy</a><span>·</span><a href="/terms">Terms of Use</a></div>
    </div>`;
  w.hidden = false;
  $('wPlay').onclick = () => createSheet(false);
  $('wPractice').onclick = () => createSheet(true);
  $('wJoin').onclick = joinSheet;
  $('wTut').onclick = () => openTutorial('home');
  $('wLb').onclick = () => lbSheet('xp');
  $('wGames').onclick = myGamesSheet;
  renderChip();
  loadRooms();
  appUpdateCheck(); pushAskHome(); // the update popup comes first; the notification card waits if it is open
}
function setSkill(k) {
  if (k <= mySkill()) return;
  store.set('rb-skill', String(k)); if (PROFILE) PROFILE.skill = k;
  if (sock.connected) send('skill', k);
}
let FIRST_TRY = 0; // set while starting a new player's first game, so the server records how far they get
function startFirstGame() {
  ac(); store.set('rb-started', '1');
  const first = store.get('rb-first') !== 'done';
  if (first) { store.set('rb-first', 'started'); FIRST_TRY = (+(store.get('rb-first-tries') || 0)) + 1; store.set('rb-first-tries', String(FIRST_TRY)); }
  if (!myName) setName('Guest ' + (100 + Math.floor(Math.random() * 900))); // they can change it later
  // First game: tutorial on. After that it is off unless the player turned it on (they move up by winning without it)
  homeN = 4; homeJ = false; homeL = 6; homePub = false; homeCoach = store.get('rb-coach') === '1' || (first && store.get('rb-coach') !== '0'); // the player turned it off: stays off
  hideWelcome(); createTable(true);
}
// Open tables: public tables with a free seat, refreshed while the home screen is showing
let roomsTimer = null, autoSeat = false, joinVia = ''; // joinVia: how this join started (admin First games)
async function loadRooms() {
  clearTimeout(roomsTimer);
  const w = $('welcome'), box = $('wRooms');
  if (!w || w.hidden || !box || S) return;
  if (sock.connected) {
    const r = await new Promise(res => sock.emit('rooms', res));
    if (r && r.ok && $('wRooms')) renderRooms(r.list || []);
  }
  roomsTimer = setTimeout(loadRooms, 5000);
}
function renderRooms(list) {
  const box = $('wRooms');
  if (!list.length) { box.innerHTML = ''; return; }
  const mine = list.filter(r => r.mine), open = list.filter(r => !r.mine);
  const item = r => `<button class="wroom ${r.mine ? 'mine' : ''}" data-code="${esc(r.code)}">
      <span class="wr-main"><b>${esc(r.host)}'s table</b>
        <span class="wr-tags">${r.mine ? '' : r.beginners ? '<i class="bg">🌱 Beginner table</i>' : `<i>Level ${r.lvl || 1}+</i>`}${r.khul ? '<i class="kh">Khul · Experts</i>' : ''}<i class="${r.joker ? 'jk' : ''}">${r.joker ? '🃏 Joker' : 'No Joker'}</i><i>${r.n} players</i><i>${r.limit === 6 ? 'Quick · 6 hands' : r.limit === 10 ? 'Normal · 10 hands' : 'Full game'}</i></span>
        <span>${r.playing ? `Playing, hand ${r.hand}${r.limit ? ' of ' + r.limit : ''}` : 'Waiting to start'}${r.names && r.names.length ? ` · with ${r.names.map(esc).join(', ')}` : ''}</span></span>
      ${r.mine ? '' : `<span class="wr-free">${r.free ? `${r.free} seat${r.free > 1 ? 's' : ''} free` : 'Full'}</span>`}<span class="wr-go">${r.mine ? 'Continue' : r.free && !(r.khul && mySkill() < 2) ? (isBeginner() ? 'Play' : 'Join') : 'Watch'}</span></button>`;
  box.innerHTML = (mine.length ? `<div class="wr-head">Your game</div>` + mine.map(item).join('') : '') + (open.length ? `<div class="wr-head">Open tables</div>` + open.map(item).join('') : '');
  box.querySelectorAll('.wroom').forEach(b => b.onclick = () => joinRoom(b.dataset.code, b.classList.contains('mine') || isBeginner() ? 'auto' : 'watch', b.classList.contains('mine') ? 'your game' : 'open tables')); // beginners sit straight away
}
function joinRoom(code, how, via = 'open tables') {
  ac(); tableCode = code; autoSeat = how || false; joinVia = via; clearTimeout(roomsTimer);
  if (myName || PROFILE) joinTable();
  else { invitePending = true; nameScreen(); }
}
function hideWelcome() { const w = $('welcome'); if (w) w.hidden = true; }
function nameField() { return `<div class="field"><span>Your name</span><input type="text" id="nameIn" maxlength="14" autocomplete="nickname" placeholder="e.g. Atif" value="${esc(myName)}"></div>`; }
function takeName() {
  const v = $('nameIn').value.trim();
  if (!v) { $('homeErr').textContent = 'Type your name first so friends know who you are.'; $('nameIn').focus(); return false; }
  setName(v); return true;
}
// Beginners (guest, or under 5 games): Joker locked, setup shows only name + Start, the rest under "More options"
// Skill stage: 0 beginner (Classic with bots), 1 Classic done, 2 Joker done. Up by 5 hands played, or a won game with the tutorial off (server sends 'skill').
const mySkill = () => Math.max(PROFILE && PROFILE.skill != null ? PROFILE.skill : 0, GPROF && GPROF.skill != null ? GPROF.skill : 0, +(store.get('rb-skill') || 0));
const isBeginner = () => mySkill() < 1;
// Hands still needed to move up (server counts them in equipped.ch / equipped.jh; 5 hands with the tutorial off)
function handsToGo(k) { const e = (ME() && ME().equipped) || {}, n = Math.max(1, 5 - (e[k] || 0)); return n === 5 ? '5 hands' : `${n} more hand${n > 1 ? 's' : ''}`; }
const COACH_FIELD = '<div class="field"><span>🎓 Coach tips</span><div class="seg text" id="segC"><button data-c="1">On</button><button data-c="0">Off</button></div></div>';
// Coach default: on for the first game; afterwards what the player last chose (rb-coach)
const coachPref = () => store.get('rb-coach') ? store.get('rb-coach') === '1' : !store.get('rb-coached');
function createSheet(practice) {
  const newbie = isBeginner();
  if (newbie) { homeJ = false; if (!createSheet.seen) homeL = 6; createSheet.seen = true; } // beginners start with Quick (6 hands)
  const lockTxt = `Play ${handsToGo('ch')} to unlock it`;
  const jTrain = mySkill() === 1; // Joker not learned yet: choosing it starts Joker training with bots
  const khulOk = mySkill() >= 2; // Khul: experts only = Joker unlocked (manager, Dec 16 2026; server checks too)
  if (!khulOk) homeK = false;
  openModal('create', `<div class="eyebrow">${practice ? 'Practice with bots' : 'New table'}</div>
    <h2>${practice ? 'Set up a practice game' : 'Create a table'}</h2>
    ${nameField()}
    ${newbie && practice ? COACH_FIELD : ''}
    ${newbie ? `<div class="sub" id="simpleNote">${homeN} players · Classic · ${homeL === 6 ? 'Quick (6 hands)' : homeL === 10 ? 'Normal (10 hands)' : 'Full game'}</div>
    <button class="primary" id="goCreate">${practice ? 'Start practice' : 'Create table'}</button>
    <button class="linkbtn" id="moreOpts">More options ▾</button><div id="optsBox" hidden>` : ''}
    <div class="field"><span>Players</span><div class="seg" id="segN">
      <button data-n="4">4<small>1 deck</small></button><button data-n="6">6<small>78 cards</small></button><button data-n="8">8<small>2 decks</small></button></div></div>
    <div class="field"><span>Mode</span><div class="seg text" id="segJ"><button data-j="0">Classic</button><button data-j="1" class="${newbie ? 'locked' : ''}">${newbie ? '🔒 ' : ''}Joker mode</button></div>${newbie ? `<small class="lock-note">🔒 Joker: ${lockTxt}</small>` : jTrain ? `<small class="lock-note" id="jNote" ${homeJ ? '' : 'hidden'}>🃏 New to Joker mode? You'll play Joker training with bots first. Play ${handsToGo('jh')} and Joker is open for all your tables.</small>` : ''}</div>
    ${khulOk ? `<div class="field"><span>Khul <small class="beta-tag">beta</small></span><div class="seg text" id="segK"><button data-k="0">Off</button><button data-k="1">On</button></div><small class="lock-note" id="kNote" ${homeK ? '' : 'hidden'}>4 players, experts only (Joker unlocked). Bidding opens at 8. The bid winner's partner opens their cards and the bid winner plays them.</small></div>` : ''}
    <div class="field"><span>Game length</span><div class="seg" id="segL">
      <button data-l="6">Quick<small>6 hands</small></button><button data-l="10">Normal<small>10 hands</small></button><button data-l="0">Full<small>no limit</small></button></div></div>
    ${practice && !newbie ? COACH_FIELD : ''}
    <div class="field"><span>Who can join</span><div class="seg text" id="segP"><button data-p="1">Anyone</button><button data-p="0">Only with link</button></div></div>
    ${practice ? '' : '<div class="field" id="swapField"><span>If the bidder fails</span><div class="seg text" id="segS"><button data-s="0">Keeps the seat</button><button data-s="1">Swaps with waiting list</button></div></div>'}
    ${newbie ? '</div>' : `<button class="primary" id="goCreate">${practice ? 'Start practice' : 'Create table'}</button>`}
    <div class="err" id="homeErr"></div>
    <button class="linkbtn" id="backHome">Back</button>`);
  const sync = () => {
    if (homeK) homeN = 4; // Khul beta: 4 players (open or link-only, like any table)
    document.querySelectorAll('#segK button').forEach(b => b.classList.toggle('on', (b.dataset.k === '1') === homeK));
    if ($('kNote')) $('kNote').hidden = !homeK;
    document.querySelectorAll('#segN button').forEach(b => b.classList.toggle('on', +b.dataset.n === homeN));
    document.querySelectorAll('#segJ button').forEach(b => b.classList.toggle('on', (b.dataset.j === '1') === homeJ));
    document.querySelectorAll('#segL button').forEach(b => b.classList.toggle('on', +b.dataset.l === homeL));
    document.querySelectorAll('#segP button').forEach(b => b.classList.toggle('on', (b.dataset.p === '1') === homePub));
    document.querySelectorAll('#segC button').forEach(b => b.classList.toggle('on', (b.dataset.c === '1') === homeCoach));
    document.querySelectorAll('#segS button').forEach(b => b.classList.toggle('on', (b.dataset.s === '1') === homeSwap));
    if ($('swapField')) $('swapField').hidden = homePub;
    if ($('simpleNote')) $('simpleNote').textContent = `${homeN} players · Classic · ${homeL === 6 ? 'Quick (6 hands)' : homeL === 10 ? 'Normal (10 hands)' : 'Full game'}`;
  };
  if ($('moreOpts')) $('moreOpts').onclick = () => { const b = $('optsBox'); b.hidden = !b.hidden; $('moreOpts').textContent = b.hidden ? 'More options ▾' : 'Fewer options ▴'; };
  homePub = !practice;
  homeCoach = coachPref();
  if ($('segS')) $('segS').onclick = e => { const b = e.target.closest('button'); if (b) { homeSwap = b.dataset.s === '1'; sync(); } };
  if ($('segC')) $('segC').onclick = e => { const b = e.target.closest('button'); if (b) { homeCoach = b.dataset.c === '1'; store.set('rb-coach', homeCoach ? '1' : '0'); sync(); } };
  sync();
  $('segP').onclick = e => { const b = e.target.closest('button'); if (!b) return; homePub = b.dataset.p === '1'; sync(); };
  $('segN').onclick = e => { const b = e.target.closest('button'); if (!b) return; if (homeK && +b.dataset.n !== 4) { $('homeErr').textContent = 'Khul is 4 players for now.'; return; } homeN = +b.dataset.n; sync(); };
  if ($('segK')) $('segK').onclick = e => { const b = e.target.closest('button'); if (b) { homeK = b.dataset.k === '1'; $('homeErr').textContent = ''; sync(); } };
  $('segJ').onclick = e => { const b = e.target.closest('button'); if (!b) return;
    if (newbie && b.dataset.j === '1') { $('homeErr').textContent = `Joker mode is locked. ${lockTxt}.`; return; }
    homeJ = b.dataset.j === '1'; if ($('jNote')) $('jNote').hidden = !homeJ;
    if ($('goCreate') && jTrain) $('goCreate').textContent = homeJ ? '▶ Start Joker training' : (practice ? 'Start practice' : 'Create table');
    sync(); };
  $('segL').onclick = e => { const b = e.target.closest('button'); if (b) { homeL = +b.dataset.l; sync(); } };
  $('goCreate').onclick = () => { if (takeName()) { ac(); createTable(practice); } };
  $('backHome').onclick = closeModal;
}
function joinSheet() {
  openModal('join', `<div class="eyebrow">Join a table</div><h2>Got a table code?</h2>
    ${nameField()}
    <div class="field"><span>Table code</span><input type="text" id="codeIn" maxlength="5" placeholder="ABCDE" autocapitalize="characters"></div>
    <button class="primary" id="goJoin">Join table</button>
    <div class="err" id="homeErr"></div>
    <button class="linkbtn" id="backHome">Back</button>`);
  $('goJoin').onclick = () => {
    const c = $('codeIn').value.trim().toUpperCase();
    if (!c) { $('homeErr').textContent = 'Type the 5 letter table code.'; return; }
    if (takeName()) { tableCode = c; joinVia = 'table code'; closeModal(); joinTable(); }
  };
  $('backHome').onclick = closeModal;
}

/* ---------- accounts: sign in, profile, levels, coins ---------- */
let FRQ = 0; // friend requests waiting
let AUTH = { auth: false }, PROFILE = null, sbClient = null, sbToken = null;
// Guests keep a profile too (XP, level, coins, themes, picture) on this phone; signing in moves it into the account
let GPROF = null;
const ME = () => PROFILE || GPROF;
const setMe = p => { if (p && p.guest) GPROF = p; else PROFILE = p; };
async function loadGuest() {
  if (PROFILE || !sock.connected) return;
  const r = await send('guest');
  if (r && r.ok && !PROFILE) { GPROF = r.profile; applyFelt(); renderChip(); if (r.daily) setTimeout(() => gainToast(`Daily reward · +${r.daily} coins`), 600); }
}
// Running inside the Patta Party Android app (the app adds "PattaPartyApp" to the user agent)
const NATIVE_APP = /PattaPartyApp/.test(navigator.userAgent || '');
const APP_AUTH_URL = 'com.dhedhitech.pattaparty://auth';
const capPlugin = n => (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins[n]) || null;
// Android phone browser (not our app): point players to the Play Store app
const ANDROID_WEB = !NATIVE_APP && /Android/i.test(navigator.userAgent || '');
const playUrl = from => 'https://play.google.com/store/apps/details?id=com.dhedhitech.pattaparty&referrer=' + encodeURIComponent('utm_source=' + (cameByInvite() ? 'invite' : 'website') + '&utm_medium=' + from);
const TROPHY = `<svg viewBox="0 0 120 120" aria-hidden="true"><defs><linearGradient id="tg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff3c4"/><stop offset=".45" stop-color="#f4c542"/><stop offset="1" stop-color="#b57b12"/></linearGradient></defs>
      <path d="M34 18h52v18c0 17-11 30-26 30S34 53 34 36z" fill="url(#tg)"/><path d="M34 24H18c0 14 7 23 18 24M86 24h16c0 14-7 23-18 24" fill="none" stroke="#e0a92e" stroke-width="6" stroke-linecap="round"/>
      <rect x="54" y="64" width="12" height="18" fill="#d99a24"/><rect x="38" y="82" width="44" height="12" rx="3" fill="url(#tg)"/><rect x="32" y="94" width="56" height="10" rx="3" fill="#8a5a10"/>
      <path d="M48 28l4 10 10 1-8 6 3 10-9-6-9 6 3-10-8-6 10-1z" fill="#fffbe6" opacity=".9" transform="translate(12 0)"/></svg>`;
// Share a win: a square picture of the result + text, through the phone's share sheet
// cors: load photos from other sites (Google) in CORS mode so the picture can still be saved; if the site refuses, we fall back to the letter
function loadImg(src, cors) { return new Promise(res => { const i = new Image(); if (cors && /^https?:/.test(src)) i.crossOrigin = 'anonymous'; i.onload = () => res(i); i.onerror = () => res(null); i.src = src; }); }
async function winImage(info) {
  const W = 1080, c = document.createElement('canvas'); c.width = c.height = W;
  const x = c.getContext('2d'), F = '"Archivo", system-ui, sans-serif';
  try { await document.fonts.load(`900 80px ${F}`); } catch (e) {}
  const g = x.createLinearGradient(0, 0, 0, W); g.addColorStop(0, '#0c1618'); g.addColorStop(1, '#14513a'); x.fillStyle = g; x.fillRect(0, 0, W, W);
  x.globalAlpha = .06; x.strokeStyle = '#fff'; x.lineWidth = 3; // chatai lines
  for (let i = -W; i < W * 2; i += 36) { x.beginPath(); x.moveTo(i, 0); x.lineTo(i + W, W); x.stroke(); x.beginPath(); x.moveTo(i, W); x.lineTo(i + W, 0); x.stroke(); }
  x.globalAlpha = 1; x.textAlign = 'center';
  x.fillStyle = '#fff'; x.font = `900 64px ${F}`; x.fillText('Patta · Party', W / 2, 120);
  const tim = await loadImg('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(TROPHY.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240"')));
  if (tim) x.drawImage(tim, W / 2 - 120, 165, 240, 240);
  const title = info.title || 'We won!'; let fs = 120; x.font = `900 ${fs}px ${F}`;
  while (fs > 70 && x.measureText(title).width > W - 120) { fs -= 6; x.font = `900 ${fs}px ${F}`; }
  x.fillStyle = '#f4c542'; x.fillText(title, W / 2, 520);
  x.fillStyle = '#e8efe9'; x.font = `600 44px ${F}`; x.fillText(info.sub, W / 2, 590);
  const team = info.team, sz = team.length > 3 ? 120 : 150, gap = 26, row = team.length * sz + (team.length - 1) * gap;
  for (let i = 0; i < team.length; i++) {
    const p = team[i], cx = W / 2 - row / 2 + i * (sz + gap) + sz / 2, cy = 720;
    x.save(); x.beginPath(); x.arc(cx, cy, sz / 2, 0, Math.PI * 2); x.closePath(); x.fillStyle = '#f4a93a'; x.fill(); x.clip();
    const av = p.av || {}, photo = av.u || (p.av === undefined && p.avatar) || '';
    const im = av.a !== undefined ? await loadImg(`/avatars/${+av.a}-a.svg`) : photo ? await loadImg(photo, true) : null;
    if (im) { const w = im.naturalWidth, h = im.naturalHeight, s = Math.min(w, h); if (s && w !== h) x.drawImage(im, (w - s) / 2, (h - s) / 2, s, s, cx - sz / 2, cy - sz / 2, sz, sz); else x.drawImage(im, cx - sz / 2, cy - sz / 2, sz, sz); } // photo: centre-crop to a square
    else if (av.e) { x.font = `${sz * .62}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`; x.textBaseline = 'middle'; x.fillText(av.e, cx, cy + 4); x.textBaseline = 'alphabetic'; }
    else { x.fillStyle = '#1b1208'; x.font = `900 ${sz * .5}px ${F}`; x.textBaseline = 'middle'; x.fillText((p.name || '?')[0].toUpperCase(), cx, cy + 4); x.textBaseline = 'alphabetic'; }
    x.restore();
    x.fillStyle = '#fff'; x.font = `700 ${team.length > 3 ? 30 : 34}px ${F}`;
    let nm = p.name || ''; while (nm.length > 3 && x.measureText(nm).width > sz + gap - 6) nm = nm.slice(0, -2) + '…';
    x.fillText(nm, cx, cy + sz / 2 + 48);
  }
  x.fillStyle = 'rgba(255,255,255,.72)'; x.font = `600 36px ${F}`; x.fillText(info.tags, W / 2, 925);
  x.fillStyle = '#f4a93a'; x.font = `800 40px ${F}`; x.fillText('Play Rung with friends · Free on Google Play', W / 2, 1010);
  return new Promise(res => c.toBlob(res, 'image/png'));
}
async function shareWin(info) {
  const text = `${info.text || `🏆 We won at Patta Party${info.margin ? ` by ${info.margin} point${info.margin === 1 ? '' : 's'}` : ''}!`} Think you can beat us? Play Patta Party free: https://www.pattaparty.com/get?ref=${info.ref || 'share_win'}`; // opens the app if installed, else Play Store (Android) or the website
  const blob = await winImage(info);
  if (NATIVE_APP) {
    const Sh = capPlugin('Share'), Fs = capPlugin('Filesystem');
    if (Sh && Fs && blob) {
      try {
        const data = await new Promise(res => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.readAsDataURL(blob); });
        const f = await Fs.writeFile({ path: 'patta-party-win.png', data, directory: 'CACHE' });
        await Sh.share({ title: info.title ? `${info.title} · Patta Party` : 'We won at Patta Party!', text, files: [f.uri], dialogTitle: 'Share your win' });
      } catch (e) {}
      return;
    }
    window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank'); // older app versions: text only
    return;
  }
  const file = blob && new File([blob], 'patta-party-win.png', { type: 'image/png' });
  try {
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) return await navigator.share({ files: [file], text });
    if (navigator.share) return await navigator.share({ text });
  } catch (e) { return; } // closed the share sheet
  if (file) { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click(); }
  try { await navigator.clipboard.writeText(text); toast('Picture saved and message copied. Paste it with the picture.'); } catch (e) { toast('Picture saved.'); }
}
// Sweep / whitewash by my team in this hand result: share info, or null
function featShare(R) {
  if (!R || !me0() || R.winner !== 0 || (R.kind !== 'sweep' && R.kind !== 'whitewash')) return null;
  const sw = R.kind === 'sweep';
  return { title: sw ? 'Clean sweep!' : 'Whitewash!', label: sw ? '🧹 Share your clean sweep' : '⚪ Share your whitewash', ref: sw ? 'share_sweep' : 'share_whitewash',
    sub: sw ? `Bid ${R.contract} · Made it without losing a trick` : `They bid ${R.contract} and won 0 tricks · 4× points`,
    text: sw ? `🧹 Clean sweep at Patta Party! We bid ${R.contract} and made it without losing a single trick.` : `⚪ Whitewash at Patta Party! The other team bid ${R.contract} and didn't win a single trick.`,
    team: (S.seats || []).filter((_, i) => i % 2 === 0).map(p => ({ name: p.name, av: p.av })), tags: `${S.n} players${S.joker ? ' · Joker mode' : ''}` };
}
// This game's sweeps / whitewashes by my team, kept for the game over sheet (per table, survives a reload)
let HL = { key: '', list: [] };
/* ---------- guests: sign-in nudge on the hand result sheet ---------- */
// Shown after the guest's first hand of a game, once more at game over, then (after 3 games) not again.
const G_LOGO = '<svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z"/><path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4 7.1-10 7.1-17.5z"/><path fill="#FBBC05" d="M10.6 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.8 2.3-8.4 2.3-6.2 0-11.5-4.1-13.4-9.8l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/></svg>';
let GG = { xp: 0, coins: 0, last: null };
let LEVELUP = null; // shown on the game over sheet after winning a game with the tutorial off
function levelUpHTML() {
  if (!LEVELUP || !S || LEVELUP.code !== S.code) return '';
  if (LEVELUP.hand == null) LEVELUP.hand = S.handNo; if (LEVELUP.hand !== S.handNo) return ''; // shown on the sheet of the hand it happened
  return LEVELUP.skill >= 2 ? '<div class="lvlup"><b>🃏 Joker mode unlocked!</b><span>Choose Joker mode for any table now.</span></div>'
    : '<div class="lvlup"><b>🎉 Level up!</b><span>All games are open now: play with friends, 6 and 8 players, and open tables.</span></div>';
}          // XP/coins a guest would have saved (server keeps them for 3 hours)
let NUDGE = { code: '', lastHand: 0, hand: 0, over: false, later: false };
function nudgeGame(R) {
  if (NUDGE.code !== S.code || R.handNo < NUDGE.lastHand) NUDGE = { code: S.code, lastHand: 0, hand: 0, over: false, later: false };
  NUDGE.lastHand = R.handNo;
}
const nudgeGames = () => +(store.get('rb-nudge') || 0);
function nudgeHTML(R, over) {
  if (PROFILE || !AUTH.auth || S.spectator || !GG.last || !me0()) return '';
  nudgeGame(R);
  if (!over) {
    if (NUDGE.hand && NUDGE.hand !== R.handNo) return '';
    if (!NUDGE.hand) {
      if (nudgeGames() >= 3 || (S.guided && R.handNo < 2)) return '';
      NUDGE.hand = R.handNo; store.set('rb-nudge', String(nudgeGames() + 1));
    }
    if (NUDGE.later) return '';
    return `<div class="nudge" id="nudge"><div class="ng-txt"><b>+${GG.last.xp} XP this hand</b><span>${GPROF ? 'Saved on this phone. Sign in with Google to keep it safe, even on a new phone.' : 'Guests don\'t keep XP and coins. Sign in with Google to save them, this game too.'}</span></div>
      <div class="ng-btns"><button class="gbtn" id="ngSign">${G_LOGO}Sign in</button><button class="linkbtn" id="ngLater">Later</button></div></div>`;
  }
  if (!NUDGE.hand || (NUDGE.over && NUDGE.over !== R.handNo)) return '';
  NUDGE.over = R.handNo;
  return `<div class="nudge" id="nudge"><div class="ng-txt"><b>You earned ${GG.xp} XP${GG.coins ? ` and ${GG.coins} coins` : ''}</b><span>${GPROF ? 'Sign in with Google so your progress is safe on any phone.' : 'Sign in with Google now to save them to your profile.'}</span></div>
    <div class="ng-btns"><button class="gbtn" id="ngSign">${G_LOGO}Sign in</button></div></div>`;
}
function bindNudge() {
  if ($('ngSign')) $('ngSign').onclick = signIn;
  if ($('ngLater')) $('ngLater').onclick = () => { NUDGE.later = true; const n = $('nudge'); if (n) n.remove(); };
}
try { HL = JSON.parse(sessionStorage.getItem('rb-hl')) || HL; } catch (e) {}
// The winning team as it was when the game ended (players who leave afterwards become bots in S.seats)
let OVER_TEAM = { key: '', team: [] };
try { OVER_TEAM = JSON.parse(sessionStorage.getItem('rb-over-team')) || OVER_TEAM; } catch (e) {}
function overTeam() {
  const key = S.code + ':' + S.handNo + ':' + S.score;
  if (OVER_TEAM.key !== key) {
    OVER_TEAM = { key, team: (S.seats || []).filter((_, i) => i % 2 === 0).map(p => ({ name: p.name, av: p.av })) };
    try { sessionStorage.setItem('rb-over-team', JSON.stringify(OVER_TEAM)); } catch (e) {}
  }
  return OVER_TEAM.team;
}
function noteHighlight(R) {
  if (!S || !R) return;
  const last = HL.list.length ? HL.list[HL.list.length - 1].hand : 0;
  if (HL.key !== S.code || R.handNo < last) HL = { key: S.code, list: [] }; // new table or new game
  const f = featShare(R);
  if (f && !HL.list.some(h => h.hand === R.handNo)) HL.list.push({ hand: R.handNo, contract: R.contract, info: f });
  try { sessionStorage.setItem('rb-hl', JSON.stringify(HL)); } catch (e) {}
}
function bindShare(id, info, label) {
  const b = $(id); if (!b) return;
  b.onclick = async () => {
    if (b.disabled) return; b.disabled = true; b.textContent = label.length < 8 ? '…' : 'Getting your picture ready…';
    try { await shareWin(info); } finally { b.disabled = false; b.textContent = label; }
  };
}
// Google Play in-app review: in the app, after a finished game (a win once 2+ games are done, or the 3rd game). Google decides if the card shows.
let reviewCounted = '';
// Our own "Rate us" box on the game over sheet (app only, after a win, 2+ games done, once per 30 days,
// never on the same day Google's own rating window was asked for, never again after tapping it)
const PLAY_PAGE = 'https://play.google.com/store/apps/details?id=com.dhedhitech.pattaparty';
let rateBoxKey = null;
function rateBoxOn(key, iWon) {
  if (rateBoxKey === key) return true;
  if (!NATIVE_APP || !iWon || store.get('rb-rated')) return false;
  const day = 24 * 3600 * 1000, now = Date.now();
  if (Number(store.get('rb-games-done') || 0) < 2) return false;
  if (now - Number(store.get('rb-rate-at') || 0) < 30 * day || now - Number(store.get('rb-review-at') || 0) < day) return false;
  store.set('rb-rate-at', String(now));
  rateBoxKey = key;
  return true;
}
const rateBoxHTML = () => `<div class="rate-box" id="rateBox"><div class="rate-q">Enjoying Patta Party?</div><div class="rate-stars">★★★★★</div>
  <button class="rate-btn" id="rateBtn">⭐ Rate us on Google Play</button><small>Takes 10 seconds. It helps more people find the game.</small></div>`;
// Hand replays (Nov 28 2026): every hand of the game, played back on the game screen itself (/?rp=, replay-play.js), to screen-record for YouTube
function replaysHTML(R) {
  const list = R.replays || []; if (!list.length) return '';
  const tag = k => (k === 'sweep' ? '🧹 ' : k === 'whitewash' ? '⚪ ' : '');
  return `<div class="hl-box rp-box"><div class="hl-head">🎬 Hand replays</div>
    <div class="rp-list">${list.map(x => `<button class="rp-btn" data-rp="${esc(x.id)}">Hand ${x.h}<small>${tag(x.kind)}${esc(x.contract)}</small></button>`).join('')}</div>
    <p class="rp-note">Tap a hand to watch it. Record your screen while it plays to make a video. Kept for 7 days.</p></div>`;
}
function bindReplays() {
  document.querySelectorAll('.rp-btn').forEach(b => b.onclick = () => openReplay(b.dataset.rp, !S.spectator && S.seats && S.seats[0] ? S.seats[0].real : null));
}
// The replay opens on top of the app (a frame with a ✕), so the table or home screen is still there when you close it
function openReplay(id, seat) {
  closeReplay();
  const d = document.createElement('div'); d.id = 'rpView';
  d.innerHTML = `<iframe src="/?rp=${encodeURIComponent(id)}${seat != null ? '&me=' + seat : ''}&embed=1" allow="autoplay; fullscreen" title="Hand replay"></iframe><button id="rpClose" aria-label="Close">✕</button>`;
  document.body.appendChild(d);
  $('rpClose').onclick = closeReplay;
}
function closeReplay() { const d = $('rpView'); if (d) d.remove(); }
addEventListener('message', e => { // replay frame: its own ✕ Close button, and the outer ✕ stays hidden
  if (e.origin !== location.origin || !e.data) return;
  if (e.data.rp === 'close') closeReplay();
  else if (e.data.rp === 'clean' && $('rpClose')) $('rpClose').hidden = !!e.data.on;
});
// My last games: the last 5 games I played, each hand with a replay (kept 7 days)
async function myGamesSheet() {
  openModal('games', `<div class="eyebrow">Replays</div><h2>🎬 My last games</h2><div id="mgList" class="mg-list"><div class="sub-muted">Loading…</div></div>
    <p class="hint">Tap a hand to watch it. Replays are kept for 7 days.</p><button class="primary" id="mgClose">Close</button>`);
  $('mgClose').onclick = closeModal;
  const r = await send('myGames'); if (modalKind !== 'games' || !$('mgList')) return;
  if (!r || !r.ok) { $('mgList').innerHTML = '<div class="sub-muted">Could not load your games. Try again in a minute.</div>'; return; }
  if (!r.list.length) { $('mgList').innerHTML = '<div class="sub-muted">No games yet. Play a game and its hands will show here.</div>'; return; }
  const when = t => { const d = new Date(t), now = new Date(), y = new Date(now - 864e5);
    const day = d.toDateString() === now.toDateString() ? 'Today' : d.toDateString() === y.toDateString() ? 'Yesterday' : d.toLocaleDateString([], { day: 'numeric', month: 'short' });
    return day + ', ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
  $('mgList').innerHTML = r.list.map(g => {
    const mt = g.me % 2, mine = g.score * (mt ? -1 : 1); // + = my team ahead
    const res = g.over ? (mine > 0 ? `<b class="good">You won by ${mine}</b>` : `<b class="bad">You lost by ${-mine}</b>`)
      : `<b>Not finished</b> · ${mine > 0 ? `ahead by ${mine}` : mine < 0 ? `behind by ${-mine}` : 'level'}`;
    const names = t => (g.seats || []).filter((_, i) => i % 2 === t).map(p => esc(p.name)).join(', ');
    const hands = g.hands.map(h => {
      const won = h.winner === mt, tag = h.kind === 'sweep' ? '🧹 ' : h.kind === 'whitewash' ? '⚪ ' : '';
      return `<button class="rp-btn mg-h ${won ? 'won' : 'lost'}" data-rp="${esc(h.id)}" data-me="${g.me}">▶ Hand ${h.h}<small>${tag}Bid ${h.v}${SYM[h.trump] || ''} · ${esc(h.bidder)}</small><small class="${won ? 'w' : 'l'}">${won ? '✓ Won' : '✗ Lost'} ${h.pts}</small></button>`;
    }).join('');
    return `<div class="mg-game"><div class="mg-top"><span>${when(g.at)}</span><span>${g.n} players${g.joker ? ' · Joker' : ''}${g.khul ? ' · Khul' : ''}</span></div>
      <div class="mg-res">${res} · ${g.hands.length} hand${g.hands.length === 1 ? '' : 's'}</div>
      <div class="mg-teams"><span class="ta">Your team:</span> ${names(mt)}<br><span class="tb">Opponents:</span> ${names(1 - mt)}</div>
      <div class="rp-list">${hands}</div></div>`;
  }).join('');
  $('mgList').querySelectorAll('.mg-h').forEach(b => b.onclick = () => openReplay(b.dataset.rp, +b.dataset.me));
}
function bindRateBox() {
  if (!$('rateBtn')) return;
  $('rateBtn').onclick = () => {
    store.set('rb-rated', '1');
    window.open(PLAY_PAGE, '_blank');
    $('rateBox').innerHTML = '<div class="rate-q">Thank you! 🙏</div>';
  };
}
function maybeAskReview(key, iWon) {
  if (!NATIVE_APP || reviewCounted === key) return;
  reviewCounted = key;
  const games = Number(store.get('rb-games-done') || 0) + 1;
  store.set('rb-games-done', String(games));
  if (pushAskOnce()) return; // first game over: ask for notifications (not the review too)
  if (Date.now() - Number(store.get('rb-review-at') || 0) < 30 * 24 * 3600 * 1000) return;
  if (!((iWon && games >= 2) || games >= 3)) return;
  const R = capPlugin('InAppReview'); if (!R) return; // older app versions don't have it
  store.set('rb-review-at', String(Date.now()));
  setTimeout(() => { try { R.requestReview().catch(() => {}); } catch (e) {} }, 2000);
}
// Google blocks sign-in inside app webviews, so the app signs in through the phone's browser and comes back with a code
async function appAuthReturn(url) {
  if (!url || url.indexOf(APP_AUTH_URL) !== 0 || !sbClient) return;
  const B = capPlugin('Browser'); if (B) { try { await B.close(); } catch (e) {} }
  const code = new URL(url).searchParams.get('code');
  if (!code) return;
  const { data, error } = await sbClient.auth.exchangeCodeForSession(code);
  if (error) { flash('Sign-in did not finish. Please try again.'); return; }
  setToken(data.session ? data.session.access_token : null);
}
function initAppAuth() {
  const A = capPlugin('App'); if (!A) return;
  A.addListener('appUrlOpen', e => appAuthReturn(e && e.url));
  if (A.getLaunchUrl) A.getLaunchUrl().then(r => appAuthReturn(r && r.url)).catch(() => {});
}
const SUPABASE_JS = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.117.2/dist/umd/supabase.js';
function loadScript(src) { return new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = src; sc.onload = res; sc.onerror = rej; document.head.appendChild(sc); }); }
async function initAuth() {
  try { AUTH = await (await fetch('/config')).json(); } catch (e) { AUTH = { auth: false }; }
  renderChip();
  if (AUTH.supabaseUrl) {
    try {
      await loadScript(SUPABASE_JS);
      sbClient = window.supabase.createClient(AUTH.supabaseUrl, AUTH.anonKey, { auth: { persistSession: true, detectSessionInUrl: true, flowType: 'pkce' } });
      sbClient.auth.onAuthStateChange((_ev, sess) => setToken(sess ? sess.access_token : null));
      const { data } = await sbClient.auth.getSession();
      setToken(data.session ? data.session.access_token : null);
      if (NATIVE_APP) initAppAuth();
    } catch (e) { console.warn('auth', e); }
  } else if (AUTH.dev && store.get('rb-dev')) authNow();
}
function setToken(t) {
  if (t === sbToken) return;
  sbToken = t;
  if (t) authNow(); else { PROFILE = null; applyFelt(); renderChip(); loadGuest(); }
}
async function authNow() {
  if (!sock.connected) return;
  let r = null;
  if (sbToken) r = await send('auth', sbToken);
  else if (AUTH.dev && store.get('rb-dev')) r = await send('devLogin', store.get('rb-dev'));
  if (r && r.ok) gotProfile(r.profile, r.daily); else loadGuest();
}
function gotProfile(p, daily) {
  PROFILE = p; GPROF = null;
  { const local = +(store.get('rb-skill') || 0); // progress made as a guest moves into the account
    if (local > (p.skill || 0)) { p.skill = local; send('skill', local); } else store.set('rb-skill', String(p.skill || 0)); }
  // Still on the automatic 'Guest NNN' name: use the account name (Dec 10 2026)
  if ((!myName || /^Guest \d+$/.test(myName)) && p.name) setName(p.name.split(' ')[0]);
  // An account that has already played (e.g. reinstalled the app): no tutorial first game on this phone
  if ((p.hands > 0 || p.games > 0) && store.get('rb-first') !== 'done') { store.set('rb-first', 'done'); store.set('rb-started', '1'); }
  { const n = $('nudge'); if (n) n.remove(); }
  applyFelt(); renderChip();
  if (modalKind === 'profile') profileSheet();
  // Signed in from the invite popup: go straight to the table
  if (invitePending) { invitePending = false; if (modalKind === 'name') closeModal(); if (tableCode && !S) joinTable(); }
  else if (tableCode && !S && sock.connected && modalKind !== 'name') joinTable();
  if (daily) setTimeout(() => gainToast(`Daily reward · +${daily} coins`), 600);
}
function signIn() {
  if (AUTH.dev && !sbClient) {
    openModal('devlogin', `<div class="eyebrow">Test sign-in</div><h2>Sign in (test mode)</h2>${nameField()}<button class="primary" id="goDev">Sign in</button><div class="err" id="homeErr"></div>`);
    $('goDev').onclick = () => { if (takeName()) { store.set('rb-dev', myName); closeModal(); authNow(); } };
    return;
  }
  if (!sbClient) { flash('Sign-in is not set up yet.'); return; }
  if (NATIVE_APP && capPlugin('Browser')) {
    sbClient.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: APP_AUTH_URL, skipBrowserRedirect: true } })
      .then(({ data }) => { if (data && data.url) capPlugin('Browser').open({ url: data.url }); else flash('Sign-in could not start. Please try again.'); });
    return;
  }
  if (inApp) { openInBrowserHelp('Google sign-in'); return; }
  sbClient.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + '/' + location.search } });
}
async function signOut() {
  if (sbClient) { try { await sbClient.auth.signOut(); } catch (e) {} }
  store.set('rb-dev', ''); sbToken = null; PROFILE = null;
  await send('signout'); applyFelt(); renderChip(); closeModal(); loadGuest();
}
// Country from the phone's time zone, so bots get local names (India, Bangladesh; everyone else Pakistani names)
function myRegion() {
  let tz = ''; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}
  return /^Asia\/(Kolkata|Calcutta)$/.test(tz) ? 'in' : /^Asia\/(Dhaka|Dacca)$/.test(tz) ? 'bd' : 'pk';
}
function avatarHTML(p, cls = '', team = '') {
  const av = p.av;
  if (av && av.a !== undefined) return `<img class="avatar char ${cls}" src="/avatars/${+av.a}${team === 'ta' ? '-a' : team === 'tb' ? '-b' : ''}.svg" alt="">`;
  if (av && av.e) return `<span class="avatar emo ${cls}">${esc(av.e)}</span>`;
  if (av && av.u) return `<img class="avatar ${cls}" src="${esc(av.u)}" alt="" referrerpolicy="no-referrer">`;
  if (p.av === null) return `<span class="avatar ${cls}">${esc((p.name || '?')[0].toUpperCase())}</span>`;
  return p.avatar ? `<img class="avatar ${cls}" src="${esc(p.avatar)}" alt="" referrerpolicy="no-referrer">` : `<span class="avatar ${cls}">${esc((p.name || '?')[0].toUpperCase())}</span>`;
}
function renderChip() {
  renderInvAuth();
  const el = $('wChip'); if (!el) return;
  const MEP = ME();
  if (MEP) {
    const pct = Math.round(100 * MEP.levelXp / MEP.levelNeed);
    el.innerHTML = `<button class="pchip" id="pchip">${avatarHTML(MEP.guest ? { ...MEP, name: myName || MEP.name } : MEP)}<span class="pc-text"><b>${esc(MEP.guest ? (myName || MEP.name) : MEP.name)}</b><span class="pc-lvl">Level ${MEP.level}<i style="--p:${pct}%"></i></span></span><span class="pc-coins">● ${MEP.coins}</span>${FRQ ? `<span class="fr-badge">${FRQ}</span>` : ''}</button>`;
    $('pchip').onclick = profileSheet;
  } else if (AUTH.auth) {
    el.innerHTML = `<button class="gbtn" id="gSignIn"><svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z"/><path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4 7.1-10 7.1-17.5z"/><path fill="#FBBC05" d="M10.6 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.8 2.3-8.4 2.3-6.2 0-11.5-4.1-13.4-9.8l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/></svg>Sign in with Google</button>
      <span class="gnote">Save your level, coins and stats</span>`;
    $('gSignIn').onclick = signIn;
  } else el.innerHTML = '';
}
function profileSheet() {
  if (!ME()) return;
  const P = ME(), pct = Math.round(100 * P.levelXp / P.levelNeed), guest = !!P.guest;
  const rate = P.games ? Math.round(100 * P.wins / P.games) + '%' : '–';
  const store_ = P.store.map(it => {
    const on = P.equipped && P.equipped.felt === it.id;
    const btn = on ? '<span class="st-on">In use</span>' : it.owned ? `<button class="secondary st-btn" data-equip="${it.id}">Use</button>`
      : it.locked ? `<span class="st-lock">Level ${it.level}</span>` : `<button class="secondary st-btn" data-buy="${it.id}"><span class="coin">●</span> ${it.price}</button>`;
    return `<div class="st-item"><span class="swatch" data-sw="${it.id}"></span><span class="st-name">${esc(it.name)}</span>${btn}</div>`;
  }).join('');
  openModal('profile', `<div class="prof-head"><button class="av-edit" id="avEdit" aria-label="Change picture">${avatarHTML(guest ? { ...P, name: myName || P.name } : P, 'big')}<span>Change</span></button><div><h2>${esc(guest ? (myName || P.name) : P.name)}</h2><span class="pc-coins">● ${P.coins} coins</span></div></div>
    <div class="lvlbar"><div class="lvl-top"><b>Level ${P.level}</b><span>${P.levelXp} / ${P.levelNeed} XP</span></div><div class="lvl-track"><i style="width:${pct}%"></i></div></div>
    <div class="res-grid">
      <div><span>Games</span><b>${P.games}</b></div><div><span>Wins</span><b>${P.wins} · ${rate}</b></div>
      <div><span>Hands played</span><b>${P.hands}</b></div><div><span>Bids made</span><b>${P.bidsMade} / ${P.bidsTotal}</b></div>
      <div><span>Sweeps & whitewashes</span><b>${P.sweeps}</b></div><div><span>Total XP</span><b>${P.xp}</b></div>
    </div>
    <button class="set-row ${store.get('rb-auto') === 'off' ? '' : 'on'}" id="autoSw"><span><b>Auto-play</b><small>When you can't win the trick, your lowest card plays by itself (Joker games: once all jokers are out)</small></span><span class="sw"><i></i></span></button>
    <div class="eyebrow">Table themes</div>
    <div class="store" id="storeList">${store_}</div>
    <p class="hint">Earn XP every hand and coins for every game. Bigger wins earn more.</p>
    ${guest ? `<div class="guest-save"><b>Saved on this phone</b><span>Sign in with Google to keep it safe if you change phone, and to add friends and join the leaderboard.</span>${AUTH.auth ? `<button class="gbtn" id="gpSign">${G_LOGO}Sign in with Google</button>` : ''}</div>`
      : `<button class="secondary fr-open" id="frOpen">👥 Friends${FRQ ? ` <span class="fr-badge in">${FRQ} new</span>` : ''}</button>`}
    <button class="primary" id="profClose">Done</button>
    ${guest ? '' : `<button class="linkbtn" id="signOutBtn">Sign out</button>
    <button class="linkbtn del-acc" id="delAccBtn">Delete my account</button>`}`);
  $('profClose').onclick = closeModal;
  $('autoSw').onclick = e => { const on = e.currentTarget.classList.toggle('on'); store.set('rb-auto', on ? 'on' : 'off'); sock.auth.autoOff = on ? 0 : 1; if (sock.connected) sock.emit('autoPlay', on); };
  if ($('signOutBtn')) $('signOutBtn').onclick = signOut;
  if ($('delAccBtn')) $('delAccBtn').onclick = deleteAccountSheet;
  if ($('gpSign')) $('gpSign').onclick = signIn;
  $('avEdit').onclick = picSheet;
  if ($('frOpen')) $('frOpen').onclick = () => friendsSheet('profile');
  $('storeList').onclick = async e => {
    const b = e.target.closest('button'); if (!b) return;
    const r = b.dataset.buy ? await send('buy', b.dataset.buy) : await send('equip', b.dataset.equip);
    if (r && r.ok) { setMe(r.profile); applyFelt(); renderChip(); profileSheet(); if (b.dataset.buy) sfx('win'); }
    else if (r && r.error) flash(r.error);
  };
}
function deleteAccountSheet() {
  openModal('delacc', `<div class="eyebrow">Delete account</div><h2>Delete your account?</h2>
    <p class="hint">Your level, XP, coins, table themes, picture and friends will be deleted for good. This cannot be undone.</p>
    <button class="primary danger" id="delYes">Delete my account</button>
    <button class="secondary del-no" id="delNo">Cancel</button><div class="err" id="delErr"></div>`);
  $('delNo').onclick = profileSheet;
  $('delYes').onclick = async () => {
    $('delYes').disabled = true;
    const r = await send('deleteAccount');
    if (!r || !r.ok) { $('delYes').disabled = false; $('delErr').textContent = (r && r.error) || 'Could not delete your account. Please try again.'; return; }
    await signOut(); flash('Your account has been deleted.');
  };
}
// Choose a profile picture: Google photo, a ready-made avatar, or an uploaded photo
const AVATARS = ['🦁', '🐯', '🦊', '🐼', '🐨', '🐸', '🦉', '🐺', '🐻', '🦄', '🐵', '🐲', '🦅', '🐬', '🐝', '🌹'];
function picSheet() {
  if (!ME()) return;
  const P = ME(), cur = P.pic || '';
  openModal('pic', `<div class="eyebrow">Profile picture</div><h2>Choose your picture</h2>
    <div class="pic-grid" id="picGrid">
      ${P.avatar ? `<button data-pic="" class="${cur === '' ? 'on' : ''}"><img class="avatar big" src="${esc(P.avatar)}" alt="" referrerpolicy="no-referrer"><small>Google</small></button>` : ''}
      ${Array.from({ length: 12 }, (_, i) => `<button data-pic="a:${i}" class="${cur === 'a:' + i ? 'on' : ''}"><img class="avatar char big" src="/avatars/${i}.svg" alt=""></button>`).join('')}
      ${AVATARS.map((e, i) => `<button data-pic="e:${i}" class="${cur === 'e:' + i ? 'on' : ''}"><span class="avatar emo big">${e}</span></button>`).join('')}
    </div>
    <label class="secondary pic-up">${cur === 'u' ? 'Upload a new photo' : 'Upload your photo'}<input type="file" id="picFile" accept="image/*" hidden></label>
    <div class="err" id="picErr"></div>
    <button class="linkbtn" id="picBack">Back</button>`);
  const save = async val => { const r = await send('setPic', val); if (r && r.ok) { setMe(r.profile); renderChip(); profileSheet(); } else if (r && r.error && $('picErr')) $('picErr').textContent = r.error; };
  $('picGrid').onclick = e => { const b = e.target.closest('button[data-pic]'); if (b) save(b.dataset.pic); };
  $('picBack').onclick = profileSheet;
  $('picFile').onchange = async e => {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    $('picErr').textContent = 'Preparing photo…';
    try { save(await shrinkPhoto(f)); } catch (err) { $('picErr').textContent = 'Could not read that photo. Try another one.'; }
  };
}
// Crop to a square and shrink to a small JPEG so it loads fast for everyone at the table
function shrinkPhoto(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const side = Math.min(img.width, img.height), c = document.createElement('canvas'); c.width = c.height = 160;
      c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 160, 160);
      URL.revokeObjectURL(url);
      let q = 0.82, d = c.toDataURL('image/jpeg', q);
      while (d.length > 58000 && q > 0.3) { q -= 0.12; d = c.toDataURL('image/jpeg', q); }
      d.length > 58000 ? rej(new Error('too big')) : res(d);
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('bad image')); };
    img.src = url;
  });
}
// Leaderboard: top signed-in players by level or by wins
async function lbSheet(sort) {
  const tabs = `<div class="seg text lb-tabs" id="lbTabs"><button data-s="xp" class="${sort === 'xp' ? 'on' : ''}">Top level</button><button data-s="wins" class="${sort === 'wins' ? 'on' : ''}">Most wins</button></div>`;
  openModal('lb', `<div class="eyebrow">Leaderboard</div><h2>Top players</h2>${tabs}<div class="lb-list" id="lbList"><div class="sub-muted">Loading…</div></div><button class="primary" id="lbClose">Close</button>`);
  $('lbClose').onclick = closeModal;
  $('lbTabs').onclick = e => { const b = e.target.closest('button[data-s]'); if (b && b.dataset.s !== sort) lbSheet(b.dataset.s); };
  const r = await send('leaderboard', sort);
  if (modalKind !== 'lb' || !$('lbList')) return;
  if (!r || !r.ok) { $('lbList').innerHTML = `<div class="sub-muted">Could not load the leaderboard. Try again in a minute.</div>`; return; }
  const row = p => `<div class="lb-row ${p.me ? 'me' : ''}"><span class="lb-rank">${p.rank <= 3 ? ['🥇', '🥈', '🥉'][p.rank - 1] : p.rank}</span>${avatarHTML({ name: p.name, av: p.av || null })}
    <span class="lb-name"><b>${esc(p.name)}${p.me ? ' (you)' : ''}</b><small>Level ${p.level} · ${p.games} game${p.games === 1 ? '' : 's'}</small></span>
    <span class="lb-val">${sort === 'wins' ? `<b>${p.wins}</b><small>wins</small>` : `<b>${p.xp}</b><small>XP</small>`}</span></div>`;
  let html = r.list.length ? r.list.map(row).join('') : '<div class="sub-muted">No players yet. Sign in and play a game to be the first.</div>';
  if (r.mine) html += `<div class="lb-gap">Your rank</div>` + row(r.mine);
  else if (PROFILE && !r.list.some(p => p.me)) html += `<div class="lb-gap">Your rank</div><div class="sub-muted">Finish a game to get on the leaderboard.</div>`;
  if (!PROFILE && AUTH.auth) html += `<div class="lb-gap"></div><button class="gbtn inv-g" id="lbSign">Sign in with Google to join the leaderboard</button>`;
  $('lbList').innerHTML = html;
  if ($('lbSign')) $('lbSign').onclick = signIn;
}
// ---- friends ----
async function friendsSheet(from) {
  openModal('friends', `<div class="eyebrow">Friends</div><h2>Your friends</h2><div class="fr-list" id="frList"><div class="sub-muted">Loading…</div></div>
    <p class="hint">Add friends by tapping a player at the table and choosing Add friend.</p><button class="primary" id="frBack">${from === 'profile' ? 'Back' : 'Close'}</button>`);
  $('frBack').onclick = () => (from === 'profile' ? profileSheet() : closeModal());
  const r = await send('friends'); if (modalKind !== 'friends' || !$('frList')) return;
  if (!r || !r.ok) { $('frList').innerHTML = `<div class="sub-muted">Could not load your friends.</div>`; return; }
  const by = k => r.list.filter(f => f.status === k);
  FRQ = by('incoming').length; renderChip();
  const row = (f, btns) => `<div class="fr-row">${avatarHTML({ name: f.name, av: f.av || null })}<span class="lb-name"><b>${esc(f.name)}</b><small>${f.status === 'friend' ? (f.online ? '<i class="on-dot"></i>Online' : 'Offline') + ' · ' : ''}Level ${f.level}</small></span><span class="fr-acts">${btns}</span></div>`;
  let html = '';
  const inc = by('incoming'), fr = by('friend'), sent = by('sent');
  if (inc.length) html += `<div class="lb-gap">Friend requests</div>` + inc.map(f => row(f, `<button class="mini ok" data-acc="${esc(f.id)}">Accept</button><button class="mini" data-rem="${esc(f.id)}">✕</button>`)).join('');
  html += `<div class="lb-gap">Friends (${fr.length})</div>` + (fr.length ? fr.map(f => row(f, `<button class="mini" data-rem="${esc(f.id)}" data-ask="1" aria-label="Remove friend">✕</button>`)).join('') : '<div class="sub-muted">No friends yet.</div>');
  if (sent.length) html += `<div class="lb-gap">Requests you sent</div>` + sent.map(f => row(f, `<button class="mini" data-rem="${esc(f.id)}">Cancel</button>`)).join('');
  $('frList').innerHTML = html;
  $('frList').onclick = async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.ask && b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Remove?'; return; }
    b.disabled = true;
    const res = b.dataset.acc ? await send('friend:accept', b.dataset.acc) : await send('friend:remove', b.dataset.rem);
    if (res && res.ok) friendsSheet(from); else b.disabled = false;
  };
}
async function inviteSheet() {
  openModal('invite', `<div class="eyebrow">Invite friends</div><h2>Invite to table ${esc(S.code)}</h2><div class="fr-list" id="invList"><div class="sub-muted">Loading…</div></div><button class="primary" id="invBack">Back to table</button>`);
  $('invBack').onclick = () => { closeModal(); if (S && S.phase === 'lobby') lobbyScreen(); };
  const r = await send('friends'); if (modalKind !== 'invite' || !$('invList')) return;
  if (!r || !r.ok) { $('invList').innerHTML = `<div class="sub-muted">Could not load your friends.</div>`; return; }
  const fr = r.list.filter(f => f.status === 'friend' && !f.here), on = fr.filter(f => f.online);
  if (!fr.length) { $('invList').innerHTML = `<div class="sub-muted">No friends to invite yet. Tap a player at the table and choose Add friend, or share the WhatsApp link.</div>`; return; }
  $('invList').innerHTML = (on.length > 1 ? `<button class="secondary" id="invAll">Invite all online friends (${on.length})</button>` : '')
    + fr.map(f => `<div class="fr-row">${avatarHTML({ name: f.name, av: f.av || null })}<span class="lb-name"><b>${esc(f.name)}</b><small>${f.online ? '<i class="on-dot"></i>Online' : f.push ? 'Offline · gets a notification' : 'Offline · share the WhatsApp link instead'}</small></span><span class="fr-acts">${f.online ? `<button class="mini ok" data-inv="${esc(f.id)}">Invite</button>` : f.push ? `<button class="mini ok" data-inv="${esc(f.id)}">🔔 Notify</button>` : ''}</span></div>`).join('');
  $('invList').onclick = async e => {
    const b = e.target.closest('button'); if (!b) return;
    const ids = b.id === 'invAll' ? on.map(f => f.id) : [b.dataset.inv];
    b.disabled = true;
    const res = await send('invite', ids);
    if (res && res.ok) { b.textContent = b.textContent.includes('Notify') ? 'Notified ✔' : 'Invited ✔'; if (b.id === 'invAll') $('invList').querySelectorAll('[data-inv]').forEach(x => { x.disabled = true; x.textContent = 'Invited ✔'; }); }
    else b.disabled = false;
  };
}
function invitePop(v) {
  let el = $('invPop'); if (!el) { el = document.createElement('div'); el.id = 'invPop'; el.className = 'inv-pop'; document.body.appendChild(el); }
  const busy = S && me0() && S.phase === 'game' && S.code !== v.code;
  el.innerHTML = `${avatarHTML({ name: v.from, av: v.av || null })}<div class="ip-text"><b>${esc(v.from)} invited you</b><span>${v.n} players${v.joker ? ' · Joker' : ''} · ${v.playing ? 'game in progress' : 'waiting to start'}${busy ? ' · you will leave this game' : ''}</span></div>
    <button class="mini ok" id="ipJoin">Join</button><button class="mini" id="ipNo" aria-label="Dismiss">✕</button>`;
  el.hidden = false; el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  sfx('support');
  clearTimeout(invitePop.t); invitePop.t = setTimeout(() => { el.hidden = true; }, 30000);
  $('ipNo').onclick = () => { el.hidden = true; };
  $('ipJoin').onclick = () => {
    el.hidden = true;
    if (S && S.code === v.code) return;
    if (S) { voiceLeave(true); chatMsgs = []; chatUnread = 0; closeChat(); renderChat(); send('leaveTable'); S = null; $('trick').innerHTML = ''; hidePanel(); }
    hideWelcome(); joinRoom(v.code, false, 'friend invite');
  };
}
// Muted players (on this phone only): their chat, voice, stickers and reactions are hidden
const MUTES = new Set((() => { try { return JSON.parse(store.get('rb-mutes') || '[]'); } catch (e) { return []; } })());
const isMuted = mid => !!mid && MUTES.has(mid);
const seatMuted = s => !!(S && S.seats[s] && isMuted(S.seats[s].mid));
function setMute(mid, on) {
  if (!mid) return;
  if (on) MUTES.add(mid); else MUTES.delete(mid);
  const all = [...MUTES]; store.set('rb-mutes', JSON.stringify(all.slice(-300)));
  if (on) chatUnread = 0;
  applyVoiceMutes(); renderChat();
}
function applyVoiceMutes() {
  if (!S || !V.peers) return;
  for (const [id, P] of V.peers) { const st = S.seats.find(x => x.voice && x.voice.sid === id); if (P.audio) P.audio.muted = !!(st && isMuted(st.mid)); }
}
const REPORT_REASONS = ['Bad language', 'Bullying or harassment', 'Cheating', 'Bad name or picture', 'Something else'];
function reportSheet(realSeat, name, mid) {
  openModal('card', `<div class="eyebrow">Report player</div><h2>Report ${esc(name)}</h2><p class="hint">What's the problem? We'll check it.</p>
    <div class="rep-list">${REPORT_REASONS.map(r => `<button class="secondary" data-rr="${esc(r)}">${esc(r)}</button>`).join('')}</div>
    <button class="linkbtn" id="repBack">Back</button>`);
  $('repBack').onclick = () => playerCard(realSeat);
  document.querySelector('.rep-list').onclick = async e => {
    const b = e.target.closest('button[data-rr]'); if (!b) return;
    document.querySelectorAll('.rep-list button').forEach(x => { x.disabled = true; });
    const r = await send('report', { real: realSeat, reason: b.dataset.rr });
    if (!r || !r.ok) { document.querySelectorAll('.rep-list button').forEach(x => { x.disabled = false; }); return; }
    setMute(mid, true); closeModal();
    toast(r.already ? `You already reported ${name}. They are muted for you.` : `Thanks, report sent. ${name} is muted for you.`);
  };
}
// Player card: tap any seat at the table
async function playerCard(realSeat) {
  const r = await send('card', realSeat); if (!r || !r.ok) return;
  const c = r.card, me = S && S.seats[0] && S.seats[0].real === realSeat && me0();
  let body;
  if (c.bot) body = `<div class="prof-head"><span class="avatar big emo">🤖</span><div><h2>${esc(c.name)}</h2><span class="sub-muted">Bot player</span></div></div>`;
  else if (c.guest) body = `<div class="prof-head">${avatarHTML({ name: c.name, av: null }, 'big')}<div><h2>${esc(c.name)}</h2><span class="sub-muted">Playing as guest</span></div></div>
    <p class="hint">${me ? 'Sign in with Google to get a profile, a picture, levels and coins.' : 'Guests have no profile yet.'}</p>`;
  else {
    const rate = c.games ? Math.round(100 * c.wins / c.games) + '%' : '–';
    const since = c.since ? new Date(c.since).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }) : '';
    body = `<div class="prof-head">${avatarHTML({ name: c.name, av: c.av || null }, 'big')}<div><h2>${esc(c.name)}</h2><span class="lvl-pill">Level ${c.level}</span>${since ? `<span class="sub-muted"> · Playing since ${since}</span>` : ''}</div></div>
    <div class="res-grid">
      <div><span>Games</span><b>${c.games}</b></div><div><span>Wins</span><b>${c.wins} · ${rate}</b></div>
      <div><span>Hands played</span><b>${c.hands}</b></div><div><span>Bids made</span><b>${c.bidsMade} / ${c.bidsTotal}</b></div>
      <div><span>Sweeps & whitewashes</span><b>${c.sweeps}</b></div><div><span>Hands won</span><b>${c.handWins}</b></div>
    </div>`;
  }
  let fbtn = '';
  if (c.fid && !c.me) {
    if (!PROFILE) fbtn = AUTH.auth ? `<p class="hint">Sign in with Google to add friends.</p>` : '';
    else fbtn = { none: `<button class="secondary fr-btn" data-fr="add">➕ Add friend</button>`, sent: `<button class="secondary fr-btn" disabled>Friend request sent</button>`,
      incoming: `<button class="secondary fr-btn" data-fr="accept">✔ Accept friend request</button>`, friend: `<button class="secondary fr-btn" disabled>✔ Friends</button>` }[c.friend] || '';
  }
  const si = S ? S.seats.findIndex(x => x.real === realSeat) : -1;
  const rel = si < 0 ? '' : `<div class="card-rel ${tcls(si)}">${si === 0 && me0() ? 'You' : teamTag(si)}${S.seats[si].bot ? ' · Bot' : !S.seats[si].connected ? ' · Away' : ''}${S.dealer === si && S.phase !== 'lobby' ? ' · Dealer' : ''}</div>`;
  // Mute and Report for other real players
  const st = si >= 0 ? S.seats[si] : null, other = st && !st.bot && st.mid && !(si === 0 && me0()) && !c.me;
  const safety = other ? `<div class="card-safety"><button class="secondary" id="cardMute">${isMuted(st.mid) ? '🔊 Unmute' : '🔇 Mute'}</button><button class="secondary" id="cardReport">🚩 Report</button></div>` : '';
  openModal('card', rel + body + fbtn + safety + `<button class="primary" id="cardClose">Close</button>`);
  $('cardClose').onclick = closeModal;
  if (other) {
    $('cardMute').onclick = () => { const on = !isMuted(st.mid); setMute(st.mid, on); toast(on ? `${st.name} is muted. You won't see their chat or hear their voice.` : `${st.name} is unmuted.`); playerCard(realSeat); };
    $('cardReport').onclick = () => reportSheet(realSeat, st.name, st.mid);
  }
  const fb = document.querySelector('.fr-btn[data-fr]');
  if (fb) fb.onclick = async () => { fb.disabled = true; const r = await send(fb.dataset.fr === 'accept' ? 'friend:accept' : 'friend:add', c.fid); if (r && r.ok) playerCard(realSeat); else fb.disabled = false; };
}
function applyFelt() { const P = ME(); document.documentElement.dataset.felt = P && P.equipped ? P.equipped.felt || 'green' : 'green'; }
function gainToast(text, big) {
  const t = document.createElement('div'); t.className = 'gain' + (big ? ' big' : ''); t.innerHTML = text;
  document.body.appendChild(t); setTimeout(() => t.remove(), big ? 3200 : 2600);
}
sockReady.push(() => {
  sock.on('skill', ({ skill, up }) => { store.set('rb-skill', String(Math.max(skill, +(store.get('rb-skill') || 0)))); if (PROFILE) PROFILE.skill = skill; if (up) LEVELUP = { skill, code: S && S.code }; });
  sock.on('guestGain', g => { if (PROFILE) return; GG = { xp: g.totalXp, coins: g.totalCoins, last: g }; });
  sock.on('profile', ({ profile, gain, saved }) => {
    if (profile && profile.guest && PROFILE) return;
    if (profile) profile.skill = Math.max(profile.skill || 0, +(store.get('rb-skill') || 0));
    setMe(profile); applyFelt(); renderChip();
    if (profile && profile.guest && gain) GG = { xp: (GG.xp || 0) + gain.xp, coins: (GG.coins || 0) + gain.coins, last: gain, total: profile.xp };
    if (saved) { GG = { xp: 0, coins: 0, last: null }; const n = $('nudge'); if (n) n.remove(); }
    if (gain && (gain.xp || gain.coins)) setTimeout(() => gainToast(`${saved ? 'Saved to your profile · ' : ''}+${gain.xp} XP${gain.coins ? ` · +${gain.coins} coins` : ''}`), saved ? 3400 : 900); // after the daily reward toast
    if (gain && gain.levelUp) setTimeout(() => { gainToast(`<b>Level ${gain.levelUp}!</b><span>+${50} bonus coins</span>`, true); confetti(['#f4a93a', '#fbf7ef', '#82d48e'], 1600, 90); sfx('win'); }, 1800);
  });
});

function nameScreen() {
  openModal('name', `<div class="eyebrow">You're invited</div>
    <h2>Join table ${esc(tableCode)}</h2>
    <p>Patta Party is a team bidding card game. Type your name, then pick a seat.</p>
    <div id="invAuth"></div>
    <div class="field"><span>Your name</span><input type="text" id="nameIn" maxlength="14" autocomplete="nickname" placeholder="e.g. Atif" value="${esc(myName)}"></div>
    <button class="primary" id="goBtn">${AUTH.auth ? 'Play as guest' : 'Join table'}</button>
    <div class="err" id="homeErr"></div>
    <button class="linkbtn" id="tutLink">New to Patta Party? Take the 2 minute tutorial</button>`);
  $('tutLink').onclick = () => openTutorial('invite');
  renderInvAuth();
  const go = () => { const v = $('nameIn').value.trim(); if (!v) { $('homeErr').textContent = 'Type your name first.'; return; } setName(v); store.set('rb-guest', String(Date.now())); invitePending = false; closeModal(); joinTable(); };
  $('goBtn').onclick = go;
  $('nameIn').onkeydown = e => { if (e.key === 'Enter') go(); };
}
// Sign-in choice at the top of the invite popup (only when Google sign-in is set up)
function renderInvAuth() {
  const el = $('invAuth'); if (!el) return;
  const b = $('goBtn'); if (b) b.textContent = AUTH.auth ? 'Play as guest' : 'Join table';
  if (!AUTH.auth || PROFILE) { el.innerHTML = ''; return; }
  el.innerHTML = `<button class="gbtn inv-g" id="invG"><svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z"/><path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.5 5.8c4.4-4 7.1-10 7.1-17.5z"/><path fill="#FBBC05" d="M10.6 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.5-5.8c-2.1 1.4-4.8 2.3-8.4 2.3-6.2 0-11.5-4.1-13.4-9.8l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/></svg>Sign in with Google</button>
    <div class="inv-note">Keep your level, coins and wins</div><div class="inv-or"><span>or play as guest</span></div>`;
  $('invG').onclick = signIn;
}
// Signed in already (or coming back from Google)? Then skip the popup
const looksSignedIn = () => { try { if (new URLSearchParams(location.search).has('code') || store.get('rb-dev')) return true; for (let i = 0; i < localStorage.length; i++) if (/^sb-.*-auth-token$/.test(localStorage.key(i))) return true; } catch (e) {} return false; };
const guestRecently = () => Date.now() - Number(store.get('rb-guest') || 0) < 3 * 24 * 3600 * 1000;
let invitePending = false;
function shareLink() { return location.origin + '/?t=' + S.code; }
let dupNo = '';
function lobbyScreen() {
  const mySeat = S.seats.find((p, i) => i === 0 && me0());
  const ordered = S.seats.map((p, i) => ({ p, i })).sort((a, b) => a.p.real - b.p.real);
  const link = shareLink();
  const wa = 'https://wa.me/?text=' + encodeURIComponent(`Join my Patta Party table (${S.n} players${S.joker ? ', Joker mode' : ''}${S.khul ? ', Khul' : ''}): ${link}`);
  const seats = ordered.map(({ p, i }) => {
    const mine = i === 0 && me0();
    const team = S.spectator ? (i % 2 === 0 ? 'Orange team' : 'Blue team') : (i % 2 === 0 ? 'Your team' : 'Opponents');
    let act = '';
    if (mine) act = 'You · tap an empty seat to move';
    else if (p.bot) act = 'Empty · tap to sit';
    else act = p.connected ? 'Taken' : 'Away';
    const short = mine ? 'You' : p.bot ? 'Sit here' : p.connected ? 'Taken' : 'Away';
    return `<button class="seatbtn ${tcls(i)} ${mine ? 'mine' : ''}" data-sit="${p.real}" ${!p.bot && !mine ? 'disabled' : ''} title="Seat ${p.real + 1} · ${team} · ${act}">
      <span class="sn">${p.bot ? '🤖 Bot' : esc(p.name)}${p.host ? ' ★' : ''}</span>
      <span class="act">${short}</span></button>`;
  }).join('');
  const watchers = S.lobbyNames.length ? `<p class="hint">Not seated yet: ${S.lobbyNames.map(esc).join(', ')}</p>` : '';
  const dupAsk = S.dup && dupNo !== S.code + S.dup.real ? `<div class="dup-ask"><b>${esc(S.dup.name)} is already sitting here.</b><span>Is that you on another phone or app?</span>
      <div class="btns"><button class="primary" id="dupYes">Yes, play here</button><button class="secondary" id="dupNo">No, I'm someone else</button></div></div>` : '';
  openModal('lobby', `${dupAsk}<div class="lob-head"><div><div class="eyebrow">Table code</div><div class="codebig">${esc(S.code)}</div></div>
    <p class="hint">${S.n} players · ${modeName()}<br>${S.limit ? S.limit + ' hands' : 'no hand limit'}</p></div>
    ${S.isHost ? `<div class="field"><span>Game length</span><div class="seg" id="lobbyL">
      <button data-l="6" class="${S.limit === 6 ? 'on' : ''}">Quick<small>6 hands</small></button><button data-l="10" class="${S.limit === 10 ? 'on' : ''}">Normal<small>10 hands</small></button><button data-l="0" class="${!S.limit ? 'on' : ''}">Full<small>no limit</small></button></div></div>` : ''}
    <div class="share"><span class="link" id="linkTxt" hidden>${esc(link)}</span>
      <div class="btns ${PROFILE ? 'three' : ''}"><a class="secondary" href="${wa}" target="_blank" rel="noopener">WhatsApp</a><button class="secondary" id="copyBtn">Copy link</button>${PROFILE ? `<button class="secondary" id="invFriends">👥 Friends</button>` : ''}</div></div>
    <div class="eyebrow">Pick your seat <span class="seat-key"><i class="ka"></i>your team <i class="kb"></i>opponents</span></div>
    <div class="seatgrid n${S.n}" id="seatGrid">${seats}</div>
    ${watchers}
    ${S.isHost ? `<div class="start-dock"><button class="primary" id="startBtn">Start game</button><p class="hint">Bots play empty seats. Friends can join later.</p><button class="linkbtn" id="leaveLobby">Leave table</button></div>`
      : `<p class="hint">${me0() ? 'Waiting for the host (★) to start the game.' : 'Tap an empty seat to sit down.'}</p>`}
    ${S.isHost ? '' : '<button class="linkbtn" id="leaveLobby">Leave table</button>'}`);
  if ($('lobbyL')) $('lobbyL').onclick = e => { const b = e.target.closest('button[data-l]'); if (b) send('setLimit', +b.dataset.l); };
  $('seatGrid').onclick = e => { const b = e.target.closest('button[data-sit]'); if (!b || b.disabled) return; send('sit', +b.dataset.sit); };
  $('copyBtn').onclick = () => {
    const done = () => { $('copyBtn').textContent = 'Copied'; setTimeout(() => { const b = $('copyBtn'); if (b) b.textContent = 'Copy link'; }, 1500); };
    try { navigator.clipboard.writeText(link).then(done, () => selectLink()); } catch (e) { selectLink(); }
  };
  if ($('startBtn')) $('startBtn').onclick = () => { ac(); send('start'); };
  $('leaveLobby').onclick = leaveTable;
  if ($('invFriends')) $('invFriends').onclick = inviteSheet;
  if ($('dupYes')) { $('dupYes').onclick = () => send('claim'); $('dupNo').onclick = () => { dupNo = S.code + S.dup.real; lobbyScreen(); }; }
}
// Invite from the table during a game: same link, WhatsApp and friends options as the waiting screen
function tableInviteSheet() {
  const link = shareLink();
  const wa = 'https://wa.me/?text=' + encodeURIComponent(`Join my Patta Party table (${S.n} players${S.joker ? ', Joker mode' : ''}${S.khul ? ', Khul' : ''}): ${link}`);
  openModal('tinvite', `<div class="eyebrow">Table code</div><div class="codebig">${esc(S.code)}</div>
    <div class="share"><span class="link" id="linkTxt">${esc(link)}</span>
      <div class="btns"><button class="secondary" id="copyBtn">Copy link</button><a class="secondary" href="${wa}" target="_blank" rel="noopener">WhatsApp</a></div></div>
    ${PROFILE ? `<button class="secondary inv-friends" id="invFriends">👥 Invite friends</button>` : ''}
    <button class="primary" id="tinvClose">Back to table</button>`);
  $('copyBtn').onclick = () => {
    const done = () => { $('copyBtn').textContent = 'Copied'; setTimeout(() => { const b = $('copyBtn'); if (b) b.textContent = 'Copy link'; }, 1500); };
    try { navigator.clipboard.writeText(link).then(done, () => selectLink()); } catch (e) { selectLink(); }
  };
  if ($('invFriends')) $('invFriends').onclick = inviteSheet;
  $('tinvClose').onclick = closeModal;
}
function selectLink() { $('linkTxt').hidden = false; const r = document.createRange(); r.selectNodeContents($('linkTxt')); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
function resultScreen() {
  const R = S.result;
  noteHighlight(R);
  const you = R.winner === 0 && me0();
  const good = S.spectator ? '' : (R.winner === 0 ? 'good' : 'bad');
  const grid = `<div class="res-grid">${R.decided ? '' : `
      <div><span>Contract</span><b>${esc(R.contract)} · ${esc(R.bidder)}</b></div>
      <div><span>Tricks</span><b>${teamName(0)} ${R.tricks[0]} · ${teamName(1)} ${R.tricks[1]}</b></div>
      <div><span>Points</span><b class="${good}">${teamName(R.winner)} +${R.pts}</b></div>`}
      <div><span>Score</span><b>${scoreText()}</b></div>
      <div><span>${teamName(0)} total won</span><b>${S.won[0]}</b></div>
      <div><span>${teamName(1)} total won</span><b>${S.won[1]}</b></div></div>`;
  if (S.phase === 'over' || R.over) {
    const w = (S.score || 0) > 0 ? 0 : 1, iWon = me0() && w === 0, margin = Math.abs(S.score || 0);
    const team = overTeam(); // captured once, when the game ends
    const trophy = TROPHY;
    const overKey = S.code + ':' + S.handNo + ':' + S.score;
    pushCountHand(R);
    if (me0()) maybeAskReview(overKey, iWon); // counts the game first; Google's window opens 2s later
    const rate = rateBoxOn(overKey, iWon);
    openModal('over', `<div class="over-hero ${iWon ? 'win' : me0() ? 'lose' : ''}"><div class="trophy">${trophy}</div>
      <div class="eyebrow">Game over · ${R.decided ? 'decided early' : R.byLimit ? 'hand limit reached' : S.handNo + ' hands'}</div>
      <h2 class="over-title ${S.spectator ? '' : w === 0 ? 'good' : 'bad'}">${iWon ? 'Your team wins!' : `${teamName(w)} ${sv(w, 'wins', 'win')}`}</h2>
      <p class="over-sub">${margin ? `Won by ${margin} point${margin === 1 ? '' : 's'}` : ''}</p></div>
      ${R.decided ? `<div class="dec-line"><span class="ico">🏁</span><span>Game decided early · hand ${R.handNo} not played<small>${esc(teamName(1 - R.winner))} could get at most ${R.decided.max} and ${sv(1 - R.winner, 'was', 'were')} ${R.decided.d} behind</small></span></div>` : ''}${R.declared ? `<div class="dec-line"><span class="ico">🏆</span><span>Last hand declared by ${esc(R.declared.you ? 'You' : R.declared.by)}<small>${R.declared.k} tricks not played (${cardTxt(R.declared.cards || [])})</small></span></div>` : ''}${grid}
      ${iWon ? '<button class="share-win" id="shareWin">🏆 Share your win</button>' : ''}
      ${rate ? rateBoxHTML() : ''}
      ${levelUpHTML()}
      ${nudgeHTML(R, true)}
      ${HL.key === S.code && HL.list.length ? `<div class="hl-box"><div class="hl-head">Your highlights</div>${HL.list.map((h, i) => `<div class="hl-row"><span>${h.info.title === 'Clean sweep!' ? '🧹 Clean sweep' : '⚪ Whitewash'} <small>Hand ${h.hand} · ${h.info.title === 'Clean sweep!' ? 'Bid' : 'They bid'} ${esc(h.contract)}</small></span><button class="hl-share" id="hl${i}">Share</button></div>`).join('')}</div>` : ''}
      ${replaysHTML(R)}
      ${S.isHost ? '<button class="primary" id="againBtn">Play again</button>' : '<p class="hint">Waiting for the host to start a new game.</p>'}
      ${ANDROID_WEB ? `<a class="get-app" href="${playUrl('game_over')}" target="_blank" rel="noopener"><span class="ga-ico">▶</span><span><b>Play in the free app</b><small>Get Patta Party on Google Play</small></span></a>` : ''}
      <button class="linkbtn" id="leaveOver">Leave table</button>`);
    bindRateBox(); bindReplays();
    if ($('shareWin')) $('shareWin').onclick = async () => {
      const b = $('shareWin'); if (b.disabled) return; b.disabled = true; b.textContent = 'Getting your picture ready…';
      try {
        await shareWin({ margin, team,
          sub: `${margin ? `By ${margin} point${margin === 1 ? '' : 's'} · ` : ''}${S.handNo} hand${S.handNo === 1 ? '' : 's'}`,
          tags: `${S.n} players${S.joker ? ' · Joker mode' : ''}` });
      } finally { if ($('shareWin')) { b.disabled = false; b.textContent = '🏆 Share your win'; } }
    };
    if (HL.key === S.code) HL.list.forEach((h, i) => bindShare('hl' + i, h.info, 'Share'));
    bindNudge();
    if ($('againBtn')) $('againBtn').onclick = () => send('again');
    $('leaveOver').onclick = leaveTable;
    return;
  }
  resultAt = Date.now() + (R.endsAt || 0);
  pushCountHand(R);
  const lvl = levelUpHTML(), ng = nudgeHTML(R, false), pg = lvl || ng ? '' : pushAgainHTML(R); // one box at a time
  const dl = R.declared ? `<div class="dec-line"><span class="ico">🏆</span><span>Declared by ${esc(R.declared.you ? 'You' : R.declared.by)}${R.declared.allowed && R.declared.allowed.length ? ` · allowed by ${esc(R.declared.allowed.join(', '))}` : ''}<small>${R.declared.k} tricks not played (${cardTxt(R.declared.cards || [])})</small></span></div>` : '';
  openModal('result', `<div class="eyebrow">Hand ${R.handNo} result</div><h2 class="${good}">${colourNames(R.title)}</h2>${dl}${grid}${lvl}
    ${R.deciderNext ? '<p><b>Scores are level after the last hand.</b> One decider hand to finish the game.</p>' : ''}
    <p>Next dealer: ${colourNames(R.next || '')}. Next hand in <b class="countdown" data-countdown>${Math.ceil((R.endsAt || 0) / 1000)}</b>s.</p>
    ${featShare(R) ? `<button class="share-win" id="shareFeat">${featShare(R).label}</button>` : ''}
    ${ng}${pg}
    ${S.isHost ? '<button class="primary" id="nextBtn">Deal now</button>' : ''}`);
  if (featShare(R)) bindShare('shareFeat', featShare(R), featShare(R).label);
  bindNudge(); bindPushAgain();
  if ($('nextBtn')) $('nextBtn').onclick = () => send('next');
}

/* ---------- main render ---------- */
function render() {
  if (!S) return;
  const handIds = new Set((S.hand || []).map(c => c.id));
  const added = [...handIds].filter(id => !prevHandIds.has(id));
  if (added.length && added.length < handIds.size + 1) {
    newIds = new Map(added.map((id, k) => [id, k]));
    if (slowDeal() && added.length <= 5) added.forEach((_, k) => setTimeout(() => sfx('deal'), k * 300));
  }
  prevHandIds = handIds;
  if (S.deadline) { deadlineAt = Date.now() + S.deadline; deadlineTotal = S.gphase === 'play' ? 8000 : 20000; } else deadlineAt = 0;
  if (!S.ask || S.ask.kind !== 'play') selected = null;

  renderTricks(); renderHeader(); renderSeats(); renderHand(); renderOpen(); renderStatus(); renderTrickCards(); renderJokers(); renderDecl();
  const t = myTurnText() || (S.ask && S.ask.kind === 'bid' ? 'Your bid' : S.ask && S.ask.kind === 'trump' ? 'Call trump' : null);
  if (t) $('stMain').textContent = t;
  renderAsk(); applyVoiceMutes();
  $('reacts').hidden = S.phase === 'lobby';
  $('reacts').classList.toggle('watching', !me0());

  if (S.phase === 'lobby') { if (!['invite', 'friends', 'card'].includes(modalKind)) lobbyScreen(); }
  else if (S.phase === 'over' && S.result) { if (modalKind !== 'over' || shownHost !== S.isHost) { resultScreen(); shownHost = S.isHost; } }
  else if (S.result) { if (modalKind !== 'result' || shownHand !== S.result.handNo || shownHost !== S.isHost) { resultScreen(); shownHand = S.result.handNo; shownHost = S.isHost; } }
  else if (modalKind && modalKind !== 'card') closeModal();
}

/* ---------- confetti ---------- */
function confetti(colors, ms = 3000, count = 150) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  let c = $('confetti');
  if (!c) { c = document.createElement('canvas'); c.id = 'confetti'; c.className = 'confetti'; document.body.appendChild(c); }
  const dpr = Math.min(2, window.devicePixelRatio || 1), W = innerWidth, H = innerHeight;
  c.width = W * dpr; c.height = H * dpr; const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const parts = Array.from({ length: count }, (_, i) => ({
    x: W * (i % 2 ? 0.15 + Math.random() * 0.2 : 0.65 + Math.random() * 0.2), y: H * 0.55 + Math.random() * 40,
    vx: (Math.random() - 0.5) * 9, vy: -(9 + Math.random() * 9), r: 4 + Math.random() * 6, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3,
    col: colors[i % colors.length], shape: i % 3,
  }));
  const t0 = performance.now(); c.style.opacity = 1;
  const step = now => {
    const t = now - t0; g.clearRect(0, 0, W, H);
    for (const p of parts) {
      p.vy += 0.32; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.rot += p.vr;
      g.save(); g.translate(p.x, p.y); g.rotate(p.rot); g.fillStyle = p.col;
      if (p.shape === 0) g.fillRect(-p.r / 2, -p.r / 4, p.r, p.r / 2);
      else if (p.shape === 1) { g.beginPath(); g.arc(0, 0, p.r / 2.4, 0, Math.PI * 2); g.fill(); }
      else { g.font = `${p.r * 2.2}px serif`; g.fillText(['♠', '♥', '♣', '♦'][Math.floor(p.r) % 4], -p.r / 2, p.r / 2); }
      g.restore();
    }
    if (t > ms - 600) c.style.opacity = Math.max(0, (ms - t) / 600);
    if (t < ms) requestAnimationFrame(step); else g.clearRect(0, 0, W, H);
  };
  requestAnimationFrame(step);
}

/* ---------- effects ---------- */
function announce(eye, sym, name, sub, cls, ms = 1700) {
  const a = $('announce'); a.className = 'announce ' + cls;
  a.innerHTML = `<span class="an-eye">${eye}</span><span class="an-sym">${sym}</span><span class="an-name">${name}</span><span class="an-sub">${sub}</span>`;
  a.hidden = false; clearTimeout(announce.t); announce.t = setTimeout(() => { a.hidden = true; }, ms);
}
function showCut(seat, s, over) {
  const to = trickPos(seat), t = tcls(seat);
  const fx = document.createElement('div');
  fx.className = `cut-fx ${t}`; fx.style.left = to.x + '%'; fx.style.top = to.y + '%';
  fx.innerHTML = `<span class="cut-ring"></span><span class="cut-slash"></span><span class="cut-label ${RED(s) ? 'red' : ''}">${over ? 'OVER CUT' : 'CUT'} <b>${SYM[s]}</b></span>`;
  $('trick').appendChild(fx); // (table shake removed: it made slower phones pause)
  setTimeout(() => fx.remove(), 1400);
}
function showJoker(seat, second) {
  const to = trickPos(seat), t = tcls(seat);
  const fx = document.createElement('div');
  fx.className = `cut-fx jfx ${t}`; fx.style.left = to.x + '%'; fx.style.top = to.y + '%';
  fx.innerHTML = `<span class="cut-ring"></span><span class="cut-label jlabel">${second ? 'CANCELLED' : 'REVERSE ⇄'}</span>`;
  $('trick').appendChild(fx); // (table spin removed: it made slower phones pause)
  setTimeout(() => fx.remove(), 1500);
}
function onFx(f) {
  if (!S || !tableCode || (S.code && S.code !== tableCode)) return;
  switch (f.type) {
    case 'deal': if (!slowDeal()) sfx('deal'); break; // slow first deal plays one sound per card
    case 'watch': toast(f.text); sfx('pop'); break;
    case 'bid': sfx('bid', f.v); break;
    case 'support': sfx('support'); break;
    case 'pass': sfx('pass'); break;
    case 'trump': sfx('trump'); announce('Trump', SYM[f.s], SNAME[f.s], colourNames(f.sub || ''), RED(f.s) ? 'red' : ''); break;
    case 'card': if (f.cut) { showCut(f.seat, f.s, f.over); sfx('cut'); } else sfx('card'); break;
    case 'joker': showJoker(f.seat, f.second); sfx('joker'); break;
    case 'trick': {
      const el = $('trick').querySelector(`[data-key="${f.showSeat}-${f.showId}"]`);
      if (el) el.classList.add('win', f.team === 0 ? 'ta' : 'tb');
      sweepTo = f.credit;
      sfx(f.team === 0 && me0() ? 'trickUs' : 'trickThem');
      break;
    }
    case 'go': sfx('trump'); announce('Khul', '🎯', `${esc(nm(f.seat))} ${f.seat === 0 && me0() ? 'go' : 'goes'} for all 13`, '52 points if every trick is won', 'jann', 1800); break;
    case 'open': sfx('trump'); announce('Khul', '🂠', `${esc(nm(f.seat))}'s cards open`, colourNames(f.sub || ''), 'jann', 1800); break;
    case 'declare': case 'decided': sfx('trump'); break;
    case 'stuck': sfx('lose'); announce('Stuck', '⇄', `${esc(nm(f.seat))} can't lead`, `${teamName(f.team)} take ${f.left} trick${f.left > 1 ? 's' : ''}`, 'jann', 2000); break;
    case 'handEnd': {
      const mine = me0() && f.team === 0;
      if (f.over) {
        const wonGame = f.gameWinner === 0;
        if (me0() && wonGame) { sfx('fanfare'); setTimeout(() => confetti(['#f4a93a', '#ffd76a', '#fbf7ef', '#82d48e'], 4200, 220), 250); }
        else if (!me0()) { sfx('win'); confetti(wonGame ? ['#f4a93a', '#fbf7ef'] : ['#6cc4d8', '#fbf7ef'], 3000, 140); }
        else sfx('lose');
      } else {
        sfx(mine ? 'win' : 'lose');
        if (mine && (f.kind === 'sweep' || f.kind === 'whitewash')) confetti(['#f4a93a', '#fbf7ef'], 1800, 90);
      }
      break;
    }
    case 'sticker': {
      if (seatMuted(f.seat)) break;
      const pos = seatPos(f.seat); const d = document.createElement('div');
      d.className = 'sticker-pop'; d.style.left = Math.min(80, Math.max(20, pos.x)) + '%'; d.style.top = Math.min(80, Math.max(14, pos.y)) + '%';
      const st = STICKERS.find(x => x.id === f.id);
      d.innerHTML = `<img src="${esc(st ? st.src : '/stickers/' + encodeURIComponent(f.id) + '.svg')}" alt="">`;
      $('table').appendChild(d); setTimeout(() => d.remove(), 2600); sfx('pop'); break;
    }
    case 'react': {
      if (seatMuted(f.seat)) break;
      const pos = seatPos(f.seat); const d = document.createElement('div');
      d.className = 'react-pop'; d.textContent = f.emo; d.style.left = pos.x + '%'; d.style.top = pos.y + '%';
      $('table').appendChild(d); setTimeout(() => d.remove(), 1900); sfx('pop'); break;
    }
  }
}

/* ---------- stickers ---------- */
let STICKERS = [];
const loadStickers = () => fetch('/stickers/list').then(r => r.json()).then(j => { STICKERS = j.list || []; STICKERS.forEach(st => { const i = new Image(); i.src = st.src; }); }).catch(() => {});
loadStickers(); setInterval(loadStickers, 10 * 60 * 1000); // new stickers from the admin page show up without a reload
function stickerTray() {
  let t = $('stkTray');
  if (t && !t.hidden) { t.hidden = true; return; }
  if (!t) { t = document.createElement('div'); t.id = 'stkTray'; t.className = 'stk-tray'; document.body.appendChild(t); }
  t.innerHTML = STICKERS.map(st => `<button data-stk="${esc(st.id)}" aria-label="${esc(st.line)}"><img src="${esc(st.src)}" alt=""></button>`).join('') || '<div class="sub-muted">Stickers are loading…</div>';
  t.hidden = false;
  t.onclick = e => { const b = e.target.closest('button[data-stk]'); if (!b) return; t.hidden = true; send('sticker', b.dataset.stk); };
}
document.addEventListener('pointerdown', e => { const t = $('stkTray'); if (t && !t.hidden && !e.target.closest('#stkTray,#stkBtn')) t.hidden = true; });

/* ---------- input ---------- */
// Khul: the bid winner taps the partner's open cards in the box at the top
$('openHand').addEventListener('click', e => {
  const el = e.target.closest('.oh-c'); if (!el || !S || !S.ask || S.ask.kind !== 'play' || !S.ask.open) return;
  const id = +el.dataset.id;
  if (!S.ask.legal.includes(id)) { el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake'); return; }
  if (coarse && selected !== id) { selected = id; renderOpen(); return; }
  selected = null;
  S.ask = null; renderHand(); renderOpen(); renderSeats();
  send('act', { kind: 'play', value: id });
});
$('hand').addEventListener('click', e => {
  const take = e.target.closest('button[data-take]');
  if (take) { send('sit', +take.dataset.take); return; }
  const el = e.target.closest('.card'); if (!el || !S || !S.ask || S.ask.kind !== 'play') return;
  const id = +el.dataset.id;
  if (!S.ask.legal.includes(id)) { el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake'); return; }
  if (coarse && selected !== id) { selected = id; renderHand(); return; }
  selected = null;
  S.ask = null; renderHand();
  send('act', { kind: 'play', value: id });
});
// First run of this version: players from before keep what they had (5+ games: everything; played before: Classic done)
// (Nov 19: testers from before the levels, like Alee, get everything incl. Joker, not just Classic)
{ const old = !store.get('rb-first') && ['rb-started', 'rb-name', 'rb-coached', 'rb-tut-seen', 'rb-games-done'].some(k => store.get(k));
  if (store.get('rb-skill') == null) store.set('rb-skill', String(old || +(store.get('rb-games-done') || 0) >= 5 ? 2 : 0));
  else if (old && !store.get('rb-skill-v2') && +store.get('rb-skill') < 2) store.set('rb-skill', '2');
  store.set('rb-skill-v2', '1'); }
const sock = io({ auth: { pid, name: myName || 'Player', app: NATIVE_APP ? 1 : 0, skill: +store.get('rb-skill') || 0, autoOff: store.get('rb-auto') === 'off' ? 1 : 0 }, autoConnect: false });
sockReady.forEach(f => f());

/* In-app browsers (WhatsApp, Facebook, Instagram) often block the microphone and speech typing */
const UA = navigator.userAgent || '';
const isAndroid = /Android/i.test(UA), isIOS = /iPhone|iPad|iPod/i.test(UA);
// Our own Android app (Capacitor) is a webview too, but it allows the mic, so it is not treated as a blocked in-app browser
const inApp = !NATIVE_APP && (/WhatsApp|FBAN|FBAV|FB_IAB|Instagram|Line\//i.test(UA) || (isAndroid && /; wv\)/.test(UA)) || (isIOS && !/Safari\//.test(UA)));
function openInBrowserHelp(feature) {
  let d = $('inapp');
  if (!d) { d = document.createElement('div'); d.className = 'modal tut-modal'; d.id = 'inapp'; document.body.appendChild(d); }
  const q = '?t=' + encodeURIComponent(tableCode || '') + '&p=' + encodeURIComponent(pid) + (myName ? '&n=' + encodeURIComponent(myName) : '');
  const url = location.origin + '/' + (tableCode ? q : '');
  const chrome = 'intent://' + location.host + '/' + (tableCode ? q : '') + '#Intent;scheme=https;package=com.android.chrome;end';
  d.innerHTML = `<div class="sheet"><div class="eyebrow">${feature} needs a full browser</div>
    <h2>Open the game in ${isIOS ? 'Safari' : 'Chrome'}</h2>
    <p>You opened the link inside ${/WhatsApp/i.test(UA) || !/FBAN|FBAV|Instagram/i.test(UA) ? "WhatsApp's" : "the app's"} built-in browser. It blocks the microphone, so voice chat and speech typing don't work here.</p>
    ${isAndroid ? `<a class="primary" style="display:block;box-sizing:border-box;text-align:center;text-decoration:none;margin-bottom:10px" href="${chrome}">Open in Chrome</a>
      <p class="hint">If that doesn't work: tap the <b>⋮</b> menu at the top right, then <b>Open in Chrome</b>.</p>`
      : `<p class="hint">Tap the <b>Safari</b> or <b>share</b> icon at the bottom or top of the screen, then <b>Open in Safari</b>. Or copy the link below and paste it into Safari.</p>`}
    <div class="share"><span class="link" id="inappLink">${esc(url)}</span><div class="btns" style="grid-template-columns:1fr"><button class="secondary" id="inappCopy">Copy link</button></div></div>
    <p class="hint">Your seat is kept. This link puts you straight back in your seat. Don't share it with others.</p>
    <button class="linkbtn" id="inappClose">Not now</button></div>`;
  d.hidden = false;
  $('inappClose').onclick = () => { d.hidden = true; };
  $('inappCopy').onclick = () => {
    const ok = () => { $('inappCopy').textContent = 'Copied'; };
    try { navigator.clipboard.writeText(url).then(ok, () => { const r = document.createRange(); r.selectNodeContents($('inappLink')); getSelection().removeAllRanges(); getSelection().addRange(r); }); } catch (e) {}
  };
}
$('reacts').innerHTML = '<span class="voicectl" id="voiceCtl"></span><button class="vbtn chatbtn" id="chatBtn" aria-label="Open chat">💬<span class="lbl"> Chat</span><span class="cbadge" id="chatBadge" hidden></span></button><button class="stk-btn" id="stkBtn" aria-label="Stickers">🎴</button>' + ['👏', '😂', '😮', '🔥', '😢', '🙏'].map(e => `<button data-r="${e}" aria-label="React ${e}">${e}</button>`).join('');
$('seats').addEventListener('click', e => {
  const take = e.target.closest('button[data-take]'); if (take) { send('sit', +take.dataset.take); return; }
  const el = e.target.closest('.seat'); if (!el || !S || !S.code || S.phase === 'lobby') return;
  if (modalKind && modalKind !== 'card') return;
  playerCard(+el.dataset.real);
});
$('reacts').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.r) send('react', b.dataset.r);
  else if (b.id === 'stkBtn') stickerTray();
  else if (b.id === 'chatBtn') openChat();
  else if (b.id === 'vJoin') voiceJoin();
  else if (b.id === 'vMute') voiceMute(!V.muted);
  else if (b.id === 'vLeave') voiceLeave(true);
};

/* ---------- voice chat (phone to phone audio; the server only passes connection messages) ---------- */
const V = { on: false, want: false, muted: false, stream: null, peers: new Map(), ice: [], me: null, talking: false, joining: false };
const talkers = new Set();
function renderVoice() {
  const el = $('voiceCtl'); if (!el) return;
  if (!V.on) el.innerHTML = `<button class="vbtn" id="vJoin" ${V.joining ? 'disabled' : ''}>${V.joining ? 'Connecting…' : '🎙 Voice'}</button>`;
  else el.innerHTML = `<button class="vbtn ${V.muted ? 'off' : 'live'}" id="vMute" aria-label="${V.muted ? 'Turn mic on' : 'Turn mic off'}">${V.muted ? '🔇 Mic off' : '🎙 Mic on'}</button><button class="vbtn" id="vLeave" aria-label="Leave voice chat">✕</button>`;
}
async function voiceJoin() {
  if (V.on || V.joining) return;
  if (inApp) { openInBrowserHelp('Voice chat'); return; }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.RTCPeerConnection) { flash('Voice chat needs a newer browser.'); return; }
  V.joining = true; renderVoice();
  try { V.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false }); }
  catch (e) { V.joining = false; renderVoice(); flash('Microphone is blocked. Allow the mic for this site in your browser settings, then try again.'); return; }
  const r = await send('voice:join');
  V.joining = false;
  if (!r || !r.ok) { stopStream(); renderVoice(); return; }
  V.on = true; V.want = true; V.muted = false; V.ice = r.ice; V.me = r.me;
  startLevel();
  r.peers.forEach(id => makePeer(id));
  renderVoice();
}
function stopStream() { if (V.stream) V.stream.getTracks().forEach(t => t.stop()); V.stream = null; }
function closePeer(id) {
  const P = V.peers.get(id); if (!P) return;
  try { P.pc.close(); } catch (e) {}
  if (P.audio) { P.audio.srcObject = null; P.audio.remove(); }
  V.peers.delete(id); talkers.delete(id);
}
function voiceLeave(byUser) {
  if (byUser) V.want = false;
  if (V.on && sock.connected) send('voice:leave');
  [...V.peers.keys()].forEach(closePeer);
  stopStream(); stopLevel();
  V.on = false; V.muted = false; V.talking = false;
  renderVoice(); if (S) renderSeats();
}
function voiceMute(m) {
  V.muted = m;
  if (V.stream) V.stream.getAudioTracks().forEach(t => { t.enabled = !m; });
  send('voice:mute', m); renderVoice();
}
function makePeer(id) {
  if (V.peers.has(id)) return V.peers.get(id);
  const pc = new RTCPeerConnection({ iceServers: V.ice });
  const P = { pc, audio: null, polite: V.me > id, makingOffer: false, ignoreOffer: false };
  V.peers.set(id, P);
  V.stream.getTracks().forEach(t => {
    const sender = pc.addTrack(t, V.stream);
    // Speech-quality audio keeps relay data low
    try { const prm = sender.getParameters(); prm.encodings = prm.encodings && prm.encodings.length ? prm.encodings : [{}]; prm.encodings[0].maxBitrate = 32000; sender.setParameters(prm).catch(() => {}); } catch (e) {}
  });
  pc.onicecandidate = e => { if (e.candidate) sock.emit('voice:signal', { to: id, data: { c: e.candidate } }); };
  pc.ontrack = e => {
    if (!P.audio) { P.audio = document.createElement('audio'); P.audio.autoplay = true; P.audio.setAttribute('playsinline', ''); P.audio.hidden = true; document.body.appendChild(P.audio); }
    P.audio.srcObject = e.streams[0]; P.audio.play().catch(() => {});
    applyVoiceMutes();
  };
  pc.onnegotiationneeded = async () => {
    try { P.makingOffer = true; await pc.setLocalDescription(); sock.emit('voice:signal', { to: id, data: { d: pc.localDescription } }); }
    catch (e) {} finally { P.makingOffer = false; }
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState !== 'failed') return;
    if (!P.retried && pc.restartIce) { P.retried = true; pc.restartIce(); return; }
    const seat = S && S.seats ? S.seats.find(x => x.voice && x.voice.sid === id) : null;
    toast(`Voice can't reach ${seat ? seat.name : 'a player'} on their network`);
  };
  return P;
}
sock.on('voice:signal', async ({ from, data }) => {
  if (!V.on || !data) return;
  const P = makePeer(from), pc = P.pc;
  try {
    if (data.d) {
      const collision = data.d.type === 'offer' && (P.makingOffer || pc.signalingState !== 'stable');
      P.ignoreOffer = !P.polite && collision;
      if (P.ignoreOffer) return;
      await pc.setRemoteDescription(data.d);
      if (data.d.type === 'offer') { await pc.setLocalDescription(); sock.emit('voice:signal', { to: from, data: { d: pc.localDescription } }); }
    } else if (data.c) {
      try { await pc.addIceCandidate(data.c); } catch (e) { if (!P.ignoreOffer) console.warn(e); }
    }
  } catch (e) { console.warn('voice', e); }
});
sock.on('voice:left', id => { closePeer(id); });
sock.on('voice:talk', ({ sid, on }) => { if (on) talkers.add(sid); else talkers.delete(sid); markTalkers(); });
function markTalkers() {
  if (!S || !S.seats) return;
  document.querySelectorAll('#seats .seat').forEach(el => {
    const i = +el.dataset.seat, p = S.seats[i];
    const t = p && p.voice && !p.voice.muted && (talkers.has(p.voice.sid) || (i === 0 && me0() && V.talking));
    el.classList.toggle('speaking', !!t);
  });
}
// Detect when I'm speaking (from my own mic only) and tell the table
let VAC = null, vTimer = null;
function startLevel() {
  try {
    VAC = VAC || new (window.AudioContext || window.webkitAudioContext)(); if (VAC.state === 'suspended') VAC.resume();
    const an = VAC.createAnalyser(); an.fftSize = 512; VAC.createMediaStreamSource(V.stream).connect(an);
    const buf = new Uint8Array(an.fftSize); let quietFor = 0;
    vTimer = setInterval(() => {
      an.getByteTimeDomainData(buf); let sum = 0; for (const v of buf) { const x = (v - 128) / 128; sum += x * x; }
      const loud = !V.muted && Math.sqrt(sum / buf.length) > 0.04;
      quietFor = loud ? 0 : quietFor + 1;
      const talking = loud || (V.talking && quietFor < 4);
      if (talking !== V.talking) { V.talking = talking; if (sock.connected) sock.emit('voice:talk', talking); markTalkers(); }
    }, 120);
  } catch (e) {}
}
function stopLevel() { clearInterval(vTimer); vTimer = null; if (V.talking && sock.connected) sock.emit('voice:talk', false); }
renderVoice();
/* ---------- text chat ---------- */
let chatMsgs = [], chatUnread = 0, chatOpen = false;
(function buildChat() {
  const d = document.createElement('div'); d.className = 'chatpanel'; d.id = 'chat'; d.hidden = true;
  d.innerHTML = `<div class="chat-head"><b>Table chat</b><button class="tut-x" id="chatClose" aria-label="Close chat">✕</button></div>
    <div class="chat-list" id="chatList"></div>
    <form class="chat-form" id="chatForm" autocomplete="off"><span class="stt" id="stt" hidden><button type="button" class="stt-mic" id="sttMic" aria-label="Speak your message">🎤</button><button type="button" class="stt-lang" id="sttLang" aria-label="Speech language"></button></span><input type="text" id="chatIn" maxlength="200" placeholder="Type a message" aria-label="Message"><button class="primary" type="submit">Send</button></form>`;
  document.body.appendChild(d);
  $('chatClose').onclick = closeChat;
  $('chatForm').onsubmit = e => {
    e.preventDefault();
    const v = $('chatIn').value.trim(); if (!v) return;
    $('chatIn').value = '';
    send('chat', v);
  };
})();
/* Speech to text: speak and the words fill the message box (Chrome, Safari, Edge) */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, recOn = false, sttLang = store.get('rb-stt') || 'en-US';
function syncStt() {
  if (!SR) return;
  $('stt').hidden = false;
  $('sttLang').textContent = sttLang === 'ur-PK' ? 'اردو' : 'EN';
  $('sttMic').classList.toggle('on', recOn);
  $('chatIn').placeholder = recOn ? 'Listening…' : 'Type a message';
}
if (SR) {
  syncStt();
  $('sttLang').onclick = () => { sttLang = sttLang === 'en-US' ? 'ur-PK' : 'en-US'; store.set('rb-stt', sttLang); if (recOn) rec.stop(); syncStt(); };
  $('sttMic').onclick = () => {
    if (recOn) { rec.stop(); return; }
    if (inApp) { openInBrowserHelp('Speech typing'); return; }
    if (V.on && !V.muted) { flash('Turn your voice chat mic off first (tap 🎙 Mic on), then use 🎤.'); return; }
    let got = false;
    rec = new SR(); rec.lang = sttLang; rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
    const before = $('chatIn').value.trim();
    rec.onresult = e => {
      let text = '';
      for (let k = e.resultIndex; k < e.results.length; k++) text = e.results[k][0].transcript; // latest phrase only (avoids repeats on Android)
      if (!text.trim()) return;
      got = true;
      $('chatIn').value = ((before ? before + ' ' : '') + text.trim()).slice(0, 200);
    };
    rec.onerror = e => {
      const why = {
        'not-allowed': 'Microphone is blocked for speech typing. Allow the mic for this site in your browser settings.',
        'service-not-allowed': "Speech typing doesn't work in this browser. Open the game link in Chrome (Android) or Safari (iPhone).",
        'audio-capture': 'No microphone found, or another app is using it. Close other apps using the mic and try again.',
        'network': 'Speech typing needs internet. Check your connection and try again.',
        'language-not-supported': 'This phone does not support speech typing in that language. Tap the language button to switch.',
        'no-speech': "Didn't hear anything. Tap 🎤 and speak right away.",
      }[e.error];
      if (why) flash(why); else if (e.error !== 'aborted') flash('Speech typing stopped (' + e.error + '). Try again.');
      got = true; // error already explained
    };
    let started = false;
    rec.onstart = rec.onaudiostart = () => { started = true; };
    rec.onend = () => { recOn = false; syncStt(); if (!got && started) flash("Didn't catch that. Tap 🎤 and speak again."); };
    // Some browsers accept start() and then silently do nothing: explain after 4 seconds
    setTimeout(() => {
      if (recOn && !started) { try { rec.abort(); } catch (e) {} recOn = false; syncStt(); openInBrowserHelp('Speech typing'); }
    }, 4000);
    try { rec.start(); recOn = true; syncStt(); }
    catch (e) { recOn = false; syncStt(); flash("Speech typing couldn't start in this browser. Try Chrome (Android) or Safari (iPhone)."); }
  };
} else {
  // Browser has no speech typing (for example Firefox or some in-app browsers): show the button with an explanation
  $('stt').hidden = false; $('sttLang').hidden = true;
  $('sttMic').onclick = () => flash("This browser can't do speech typing. Open the game link in Chrome (Android) or Safari (iPhone).");
}
function openChat() { chatOpen = true; chatUnread = 0; $('chat').hidden = false; renderChat(); if (!coarse) $('chatIn').focus(); }
function closeChat() { chatOpen = false; if (recOn && rec) rec.stop(); if ($('chat')) $('chat').hidden = true; }
function renderChat() {
  const b = $('chatBadge'); if (b) { b.hidden = !chatUnread; b.textContent = chatUnread > 9 ? '9+' : chatUnread; }
  if (!chatOpen) return;
  const list = $('chatList');
  const shown = chatMsgs.filter(m => m.mine || !isMuted(m.mid));
  list.innerHTML = shown.length ? shown.map(m => {
    const cls = m.seat == null ? 'aud' : tcls(m.seat);
    const who = m.seat == null && !m.mine ? `${esc(m.name)} <small>(audience)</small>` : esc(m.name);
    return `<div class="cmsg ${m.mine ? 'mine' : ''}"><span class="pn ${cls}">${who}</span> ${esc(m.text)}</div>`;
  }).join('') : '<p class="hint">No messages yet. Say hi to the table.</p>';
  list.scrollTop = list.scrollHeight;
}
async function loadChat() {
  const r = await send('chatHistory');
  if (r && r.ok) { chatMsgs = r.list; renderChat(); }
}
function chatBubble(m) {
  if (m.seat == null || !S || S.phase === 'lobby' || (!m.mine && isMuted(m.mid))) return;
  const pos = seatPos(m.seat), d = document.createElement('div');
  d.className = 'chat-bubble ' + tcls(m.seat); d.textContent = m.text.length > 60 ? m.text.slice(0, 57) + '…' : m.text;
  d.style.left = pos.x + '%'; d.style.top = pos.y + '%';
  $('table').appendChild(d); setTimeout(() => d.remove(), 3600);
  // Keep the bubble on screen for side seats (it is centred on the seat)
  const t = $('table').getBoundingClientRect(), pad = 6, W = document.documentElement.clientWidth;
  const cx = t.left + t.width * pos.x / 100, left = cx - d.offsetWidth / 2, right = cx + d.offsetWidth / 2;
  if (left < pad) d.style.marginLeft = (pad - left) + 'px';
  else if (right > W - pad) d.style.marginLeft = (W - pad - right) + 'px';
}
sock.on('chat', m => {
  chatMsgs.push(m); if (chatMsgs.length > 50) chatMsgs.shift();
  if (!chatOpen && !m.mine && !isMuted(m.mid)) { chatUnread++; sfx('pop'); }
  renderChat(); chatBubble(m);
});

/* ---------- connection ---------- */
function setName(v) { myName = v.slice(0, 14); store.set('rb-name', myName); sock.auth.name = myName; if (sock.connected) sock.emit('rename', myName); }
function send(ev, data) {
  return new Promise(res => {
    if (!sock.connected) { flash('Reconnecting… try again in a moment'); return res(null); }
    const cb = r => { if (r && r.error) flash(r.error); res(r); };
    if (data === undefined) sock.emit(ev, cb); else sock.emit(ev, data, cb);
  });
}
function toast(msg) {
  let t = $('toast'); if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; document.body.appendChild(t); }
  t.textContent = msg; t.classList.remove('show'); void t.offsetWidth; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 3500);
}
function flash(msg) { const c = $('conn'); c.innerHTML = esc(msg); c.hidden = false; clearTimeout(flash.t); flash.t = setTimeout(() => { if (sock.connected) c.hidden = true; }, 2600 + msg.length * 35); }
let waking = null;
// Render's free plan puts the server to sleep after 15 minutes without normal web requests (game moves don't count),
// which ends games in progress. While at a table, send a tiny request every 4 minutes to keep it awake.
setInterval(() => { if (S && S.code) fetch('/health', { cache: 'no-store' }).catch(() => {}); }, 4 * 60 * 1000);
function connecting() {
  const c = $('conn'); c.hidden = false;
  c.innerHTML = '<span class="spin"></span>Connecting…';
  clearTimeout(waking); waking = setTimeout(() => { if (!sock.connected) c.innerHTML = '<span class="spin"></span>Waking the game server. This can take up to a minute…'; }, 3500);
}
let awaitingCreate = false;
async function createTable(practice) {
  awaitingCreate = true;
  if (homeJ && mySkill() === 1) { // Joker training: 4 players with bots, private; tutorial on the first time
    practice = true; homeN = 4; homePub = false;
    homeCoach = store.get('rb-coach') === '1' || (!store.get('rb-jtrain') && store.get('rb-coach') !== '0'); store.set('rb-jtrain', '1');
  }
  const khul = homeK && !FIRST_TRY; // Khul beta: no tutorial on Khul tables
  const r = await send('create', { n: homeN, joker: homeJ, limit: homeL, pub: homePub, swap: !practice && !homePub && homeSwap, guided: !!(practice && homeCoach && !khul), khul: khul || undefined, region: myRegion(), first: FIRST_TRY || undefined });
  FIRST_TRY = 0;
  awaitingCreate = false;
  if (!r || !r.ok) return;
  tableCode = r.code; history.replaceState(null, '', '/?t=' + r.code); store.set('rb-table', r.code);
  if (practice) { ac(); send('start'); }
}
let joinBusy = false;
async function joinTable() {
  if (joinBusy) return;
  joinBusy = true;
  const auto = autoSeat; autoSeat = false;
  const via = resuming ? 'resume' : joinVia || 'link'; joinVia = '';
  let r; try { r = sock.connected ? await new Promise(res => sock.emit('join', tableCode, { ...(auto === 'watch' ? { watch: true } : auto ? { seat: 'auto' } : {}), via }, x => { if (x && x.error) flash(x.error); res(x); })) : await send('join', tableCode); } finally { joinBusy = false; }
  if (r && r.ok) { history.replaceState(null, '', '/?t=' + r.code); store.set('rb-table', r.code); if (V.want && !V.on) setTimeout(voiceJoin, 600); loadChat(); }
  else { const quiet = resuming; tableCode = null; store.set('rb-table', ''); history.replaceState(null, '', '/'); S = null; homeScreen(quiet ? '' : r && r.error); }
  resuming = false;
}
function leaveTable() {
  voiceLeave(true); chatMsgs = []; chatUnread = 0; closeChat(); renderChat();
  send('leaveTable'); tableCode = null; S = null; store.set('rb-table', ''); history.replaceState(null, '', '/');
  $('trick').innerHTML = ''; hidePanel(); homeScreen();
  boot();
}
// Where this player came from, sent once per phone (admin "Where new players came from"):
// app = Google Play install referrer (app with the InstallRef plugin); website = ?ref= from a /get share link
const urlRef = (new URLSearchParams(location.search).get('ref') || '').replace(/[^a-z_]/gi, '').slice(0, 30);
// Came by invite (Dec 18 2026): website = utm_source=invite&utm_medium=web; app installed from Play without a campaign whose first
// open here was a friend's table link = utm_source=invite&utm_medium=app (Google's own referrer kept after &play=). The app often
// reports before the link page loads, so an invite found later is sent once more with fix: 1 (server only upgrades a no-campaign row).
async function sendSource() {
  const inv = cameByInvite(), sent = store.get('rb-src-sent');
  if (sent && (!inv || sent === 'inv')) return;
  let body = null;
  if (NATIVE_APP) {
    const ir = capPlugin('InstallRef');
    let ref = '', at = 0;
    if (ir) { try { const r = await ir.get(); ref = String((r && r.ref) || '').slice(0, 300); at = +(r && r.at) || 0; } catch (e) {} }
    if (inv) { const s = new URLSearchParams(ref).get('utm_source') || ''; if (!s || s === 'google-play' || s === '(not set)') ref = 'utm_source=invite&utm_medium=app' + (ref ? '&play=' + encodeURIComponent(ref) : ''); }
    if (ref || at) body = { app: 1, ref, at }; // older app version without InstallRef: nothing known unless it came by invite
  } else if (urlRef) body = { app: 0, ref: 'utm_source=' + urlRef, at: 0 };
  else if (inv) body = { app: 0, ref: 'utm_source=invite&utm_medium=web', at: 0 };
  if (!body) return;
  const isInv = body.ref.startsWith('utm_source=invite');
  if (sent && !isInv) { store.set('rb-src-sent', 'inv'); return; } // already reported a real campaign: keep it
  sock.emit('source', sent ? { ...body, fix: 1 } : body, r => { if (r && r.ok) store.set('rb-src-sent', isInv ? 'inv' : '1'); });
}
sock.on('connect', async () => {
  clearTimeout(waking); $('conn').hidden = true;
  await authNow();
  sendSource();
  if (PUSH_TOKEN) sock.emit('pushToken', PUSH_TOKEN);
  if (tableCode && myName && !invitePending) joinTable();
  else if (!tableCode) loadRooms();
});
sock.on('disconnect', () => { connecting(); if (V.on) { const w = V.want; voiceLeave(false); V.want = w; } });
sock.on('connect_error', () => connecting());
sock.on('state', st => {
  if (awaitingCreate && !tableCode) tableCode = st.code;
  if (!tableCode || st.code !== tableCode) return;
  hideWelcome(); applyState(st);
});
// After a short freeze (weak internet) game updates arrive in a burst and the screen could jump past a whole trick.
// If a finished trick was not on screen for about a second, show it first, then sweep it and carry on.
const trickSeen = {}; let heldState = null, holdUntil = 0;
function applyState(st) {
  const now = Date.now();
  if (now < holdUntil) { heldState = st; return; }
  const lt = st.lastTrick, key = lt && st.code + ':' + lt.k;
  if (lt && st.phase === 'game' && !(st.trick && st.trick.length) && S && S.code === st.code) {
    const seen = trickSeen[key], need = seen ? 1100 - (now - seen) : 1300;
    if (need > 120) {
      trickSeen[key] = seen || now;
      S = Object.assign({}, st, { trick: lt.cards }); render();
      const el = $('trick').querySelector(`[data-key="${lt.ws}-${lt.wid}"]`);
      if (el) el.classList.add('win', lt.team === 0 ? 'ta' : 'tb');
      sweepTo = lt.to; heldState = st; holdUntil = now + need;
      setTimeout(() => { holdUntil = 0; const h = heldState; heldState = null; if (h && tableCode && h.code === tableCode) applyState(h); }, need);
      return;
    }
  }
  S = st; render();
  if (window.coachTick) coachTick(); // the coach also sees states shown after a held trick (no new 'state' event then)
  if (S.trick && S.trick.length >= S.n && !trickSeen[S.code + ':' + S.trickNo]) trickSeen[S.code + ':' + S.trickNo] = now;
}
sock.on('fx', f => onFx(f));
sock.on('invite', v => invitePop(v));
sock.on('friend:count', n => { FRQ = Number(n) || 0; renderChip(); });
sock.on('friend:notify', v => {
  if (v.kind === 'request') { FRQ++; renderChip(); }
  toast(v.kind === 'request' ? `${v.name} sent you a friend request. Open your profile, then Friends.` : `${v.name} is now your friend`);
  sfx('pop');
  if (modalKind === 'friends') friendsSheet('profile');
});

/* ---------- header buttons ---------- */
function syncSound() { $('soundBtn').classList.toggle('muted', muted); $('soundBtn').textContent = muted ? 'Sound off' : 'Sound'; }
$('soundBtn').onclick = () => { muted = !muted; store.set('rb-muted', muted ? '1' : '0'); syncSound(); if (!muted) sfx('turn'); };
syncSound();
$('rulesBtn').onclick = () => { $('rules').hidden = false; };
$('awayBtn').onclick = () => send('away', true);
$('coachBtn').onclick = () => window.coachToggle && coachToggle();
$('tblInvite').onclick = tableInviteSheet;
// Leaving the app (call, WhatsApp, home screen): the server marks you away after 10 seconds, and back when you return
document.addEventListener('visibilitychange', () => { if (S && me0() && sock.connected) sock.emit('hidden', document.hidden); });
$('rulesClose').onclick = () => { $('rules').hidden = true; };
$('rulesTut').onclick = () => { $('rules').hidden = true; openTutorial(S ? 'game' : 'home'); };
window.tutorialPractice = () => { homeCoach = true; if (myName) { ac(); createTable(true); } else createSheet(true); };
$('leaveBtn').onclick = () => {
  if (!S) { homeScreen(); return; }
  const b = $('leaveBtn');
  if (!leaveArmed) { leaveArmed = true; b.textContent = 'Tap to leave'; b.classList.add('leave-confirm'); setTimeout(() => { leaveArmed = false; b.textContent = 'Leave'; b.classList.remove('leave-confirm'); }, 3000); return; }
  leaveArmed = false; b.textContent = 'Leave'; b.classList.remove('leave-confirm');
  // First game: one gentle "are you sure", since new players often leave the coached game by mistake
  if (S.guided && store.get('rb-first') !== 'done') {
    openModal('leaveask', `<h2>Leave your first game?</h2><p class="hint">The coach shows you every step. It only takes a few minutes.</p>
      <p class="hint" dir="rtl" style="text-align:right">کوچ ہر قدم پر مدد کرے گا۔ صرف چند منٹ لگیں گے۔</p>
      <button class="primary" id="laStay">Keep playing</button><button class="linkbtn" id="laGo">Leave</button>`);
    document.body.classList.add('asking-leave'); // hide the coach bubble while asking
    const done = () => { document.body.classList.remove('asking-leave'); closeModal(); };
    $('laStay').onclick = done; $('laGo').onclick = () => { done(); leaveTable(); };
    return;
  }
  leaveTable();
};
window.addEventListener('resize', () => { if (S) { renderHand(); renderSeats(); renderTrickCards(); renderJokers(); } });
document.addEventListener('pointerdown', () => ac(), { once: true });

/* ---------- boot: a sample table behind the home screen ---------- */
function boot() {
  S = { n: 4, code: '', phase: 'demo', spectator: false, seats: [{ name: 'You', bot: false, connected: true, real: 0 }, { name: 'Sana', bot: true, real: 1, av: { a: 2 } }, { name: 'Bilal', bot: true, real: 2, av: { a: 1 } }, { name: 'Hira', bot: true, real: 3, av: { a: 3 } }], score: 0, won: [0, 0], hand: [], counts: [5, 5, 5, 5], tricks: [0, 0, 0, 0], log: [], main: '', trick: [] };
  renderHeader(); renderSeats(); renderHand();
  $('stMain').textContent = 'Create a table or join one to play'; $('stLog').textContent = '';
  $('contract').innerHTML = '<div class="c1">Patta Party</div><div class="c2">4, 6 or 8 players</div>';
  S = null;
}
boot();
// Opened the game without a link but were in a game before: go straight back to it
let resuming = false;
if (RP_ID) loadScript('/replay-play.js');
else if (!tableCode && store.get('rb-table') && myName) { tableCode = store.get('rb-table'); resuming = true; history.replaceState(null, '', '/?t=' + tableCode); connecting(); }
else if (tableCode) {
  if (looksSignedIn() || (myName && guestRecently())) connecting();
  else { invitePending = true; nameScreen(); }
}
else homeScreen();
// Android back button (app only): close what is open, else press twice to leave the table or exit the app
let backAt = 0;
function appBack() {
  const vis = id => $(id) && !$(id).hidden;
  if ($('rpView')) { closeReplay(); return; }
  if (vis('stkTray')) { $('stkTray').hidden = true; return; }
  if (vis('inapp')) { $('inapp').hidden = true; return; }
  if (vis('tut') && $('tutClose')) { $('tutClose').click(); return; }
  if (vis('rules')) { $('rules').hidden = true; return; }
  if (chatOpen) { closeChat(); return; }
  if (modalKind === 'pushask' && pushAskSkip) { pushAskSkip(); return; }
  if (modalKind && !['lobby', 'result', 'over', 'name'].includes(modalKind)) { closeModal(); return; }
  const atTable = !!(S && tableCode);
  if (Date.now() - backAt > 2500) { backAt = Date.now(); toast(atTable ? 'Press back again to leave the table' : 'Press back again to exit'); return; }
  backAt = 0;
  if (atTable) leaveTable();
  else { const A = capPlugin('App'); if (A && A.exitApp) A.exitApp(); }
}
if (NATIVE_APP) { const A = capPlugin('App'); if (A) A.addListener('backButton', appBack); }
// Push notifications (app with the PushNotifications plugin; needs Firebase in the app build). Tapping one opens its link (table invite).
// When to ask (manager, Dec 19 2026; only 3 of 34 new players finished a first game, so asking at its end missed most):
// new players right after "Start playing" (pushAsk before startFirstGame), everyone else the next time the home screen shows
// (pushAskHome); game over stays as the last chance (pushAskOnce, popup only). Asked once: rb-push-asked.
function pushPlugin() {
  const C = window.Capacitor; if (!NATIVE_APP || (C && C.isPluginAvailable && !C.isPluginAvailable('PushNotifications'))) return null; // older apps don't have it
  return capPlugin('PushNotifications');
}
function pushInit() {
  const P = pushPlugin(); if (!P) return;
  P.addListener('registration', t => { if (t && t.value) { PUSH_TOKEN = t.value; if (sock.connected) sock.emit('pushToken', t.value); } });
  P.addListener('registrationError', () => {});
  P.addListener('pushNotificationActionPerformed', a => { const u = a && a.notification && a.notification.data && a.notification.data.url; if (u) appGameLink(u); });
  P.checkPermissions().then(r => { if (r && r.receive === 'granted') P.register().catch(() => {}); }).catch(() => {});
}
let PUSH_TOKEN = null;
function pushAskOnce() {
  const P = pushPlugin(); if (!P || store.get('rb-push-asked')) return false;
  store.set('rb-push-asked', '1');
  setTimeout(() => P.requestPermissions().then(pushAnswer).catch(() => {}), 1500);
  return true;
}
// Android's answer: register, or remember the "no" so the hand result sheet can offer it again later
function pushAnswer(r) {
  const P = pushPlugin();
  if (r && r.receive === 'granted') { if (P) P.register().catch(() => {}); return true; }
  store.set('rb-push-no', String(+(store.get('rb-push-no') || 0) + 1)); store.set('rb-push-next', String(pushHands() + 5));
  return false;
}
// Asking again (manager, Dec 19 2026): after a "Don't allow", a small box on the hand result sheet offers it again 5 hands later,
// and 5 hands after that if ignored, at most 3 times. Android allows one more popup after a no; after a second no only phone
// Settings can turn them on (checkPermissions says 'denied'), which stops the box for good.
const pushHands = () => +(store.get('rb-hands') || 0);
let pushHandKey = '', pushAgainKey = '';
function pushCountHand(R) { // once per hand played in the app
  if (!NATIVE_APP || S.spectator || !me0()) return;
  const k = R.replay || (S.code + ':' + R.handNo + ':' + (S.score || 0));
  if (k === pushHandKey) return;
  pushHandKey = k; store.set('rb-hands', String(pushHands() + 1));
}
function pushAgainHTML(R) {
  if (!NATIVE_APP || S.spectator || !me0() || !pushPlugin()) return '';
  if (!+(store.get('rb-push-no') || 0) || +(store.get('rb-push-shown') || 0) >= 3) return '';
  const k = R.replay || (S.code + ':' + R.handNo);
  if (pushAgainKey !== k && pushHands() < +(store.get('rb-push-next') || 0)) return '';
  pushAgainKey = k; // stays on this hand's sheet if it is drawn again
  return `<div class="push-again" id="pushAgain" hidden><div class="pg-txt"><b>🔔 Know when friends invite you to play</b>
    <span dir="rtl">جب کوئی دوست کھیلنے بلائے تو اطلاع ملے</span></div><button class="pg-on" id="pgOn">Turn on</button></div>`;
}
function bindPushAgain() {
  const P = pushPlugin(); if (!$('pushAgain') || !P) return;
  P.checkPermissions().then(r => {
    const s = r && r.receive;
    if (s === 'granted') { P.register().catch(() => {}); store.set('rb-push-shown', '3'); return; }
    if (s !== 'prompt' && s !== 'prompt-with-rationale') { store.set('rb-push-shown', '3'); return; } // Android won't show it any more
    const box = $('pushAgain'); if (!box) return;
    box.hidden = false;
    if (store.get('rb-push-seen') !== pushAgainKey) { // counts once per hand
      store.set('rb-push-seen', pushAgainKey);
      store.set('rb-push-shown', String(+(store.get('rb-push-shown') || 0) + 1)); store.set('rb-push-next', String(pushHands() + 5));
    }
    $('pgOn').onclick = () => {
      $('pgOn').disabled = true;
      P.requestPermissions().then(r2 => {
        const b = $('pushAgain');
        if (pushAnswer(r2)) { store.set('rb-push-shown', '3'); if (b) b.innerHTML = '<div class="pg-txt"><b>✓ Notifications are on</b></div>'; }
        else if (b) b.remove();
      }).catch(() => { if ($('pgOn')) $('pgOn').disabled = false; });
    };
  }).catch(() => {});
}
// Update popup (manager, Dec 19 2026): when the app opens on the home screen with a build older than APP_LATEST
// (APP_LATEST, APP_NEW and updTried are declared above welcomeScreen, which runs before this part of the file). Later = again tomorrow.
function appUpdateCheck() {
  const A = capPlugin('App');
  if (updTried || !NATIVE_APP || !APP_LATEST || !A || !A.getInfo) return;
  updTried = true;
  A.getInfo().then(i => {
    const b = +((i && i.build) || 0);
    if (!b || b >= APP_LATEST) return;
    const key = APP_LATEST + ':' + new Date().toDateString();
    if (store.get('rb-upd-later') === key) return;
    const w = $('welcome');
    if (S || tableCode || modalKind || !w || w.hidden) { updTried = false; return; } // left home meanwhile: next time
    openModal('update', `<div class="push-ask"><div class="pa-bell">🆕</div>
      <h2>New version of Patta Party</h2><p class="hint pa-ur" dir="rtl">نیا ورژن آ گیا ہے</p>
      <p class="hint">${esc(APP_NEW[0])}</p><p class="hint pa-ur" dir="rtl">${esc(APP_NEW[1])}</p>
      <button class="primary" id="upGo">Update now <span class="pa-ok-ur">· اپڈیٹ کریں</span></button>
      <button class="linkbtn" id="upLater">Later</button></div>`);
    $('upGo').onclick = () => { closeModal(); window.open(PLAY_PAGE, '_blank'); };
    $('upLater').onclick = () => { store.set('rb-upd-later', key); closeModal(); };
  }).catch(() => { updTried = false; });
}
// The plugin if Android's popup can still be shown, else null. Android 12 and older: already allowed, so no card, just register.
function pushPending() {
  const P = pushPlugin(); if (!P || store.get('rb-push-asked')) return Promise.resolve(null);
  return Promise.race([P.checkPermissions(), new Promise(res => setTimeout(() => res(null), 1500))]).then(r => {
    const s = r && r.receive;
    if (!s) return null;
    if (s === 'granted' || s === 'denied') { store.set('rb-push-asked', '1'); if (s === 'granted') P.register().catch(() => {}); return null; }
    return P; // 'prompt' or 'prompt-with-rationale'
  }).catch(() => null);
}
// One line saying why (English + Urdu) and an OK button, then Android's own Allow / Don't allow popup. then() runs after it either way.
let pushAskSkip = null; // Android back on the card: not now (asked again another time), carry on
function pushAsk(then) {
  let gone = false; const go = () => { if (!gone) { gone = true; pushAskSkip = null; if (then) then(); } };
  pushPending().then(P => {
    if (!P) return go();
    pushAskSkip = () => { closeModal(); go(); };
    openModal('pushask', `<div class="push-ask"><div class="pa-bell">🔔</div>
      <h2>Get told when friends invite you to play</h2>
      <p class="hint pa-ur" dir="rtl">جب کوئی دوست کھیلنے کے لیے بلائے تو آپ کو اطلاع ملے گی</p>
      <button class="primary" id="paOk">OK <span class="pa-ok-ur">· ٹھیک ہے</span></button></div>`);
    $('paOk').onclick = () => {
      store.set('rb-push-asked', '1'); closeModal();
      const t = setTimeout(go, 20000); // never leave a new player stuck if Android doesn't answer
      P.requestPermissions().then(pushAnswer).catch(() => {}).finally(() => { clearTimeout(t); go(); });
    };
  });
}
// Home screen: players who have used the app before are asked once, a moment after it shows (a brand-new phone waits for Start).
// pushHomeTried is declared above welcomeScreen, because the home screen is drawn before this part of the file runs.
function pushAskHome() {
  if (pushHomeTried || !pushPlugin() || store.get('rb-push-asked') || (freshPhone && !store.get('rb-started'))) return;
  pushHomeTried = true;
  setTimeout(() => {
    const w = $('welcome');
    if (S || tableCode || modalKind || !w || w.hidden) { pushHomeTried = false; return; } // left home meanwhile: try next time
    pushAsk();
  }, 1200);
}
// Game links (e.g. a WhatsApp table invite) that open the app: load that page inside the app
function appGameLink(url) {
  let u; try { u = new URL(url); } catch (e) { return; }
  if (u.protocol !== 'https:' || !/^(www\.)?pattaparty\.com$/.test(u.hostname)) return;
  if (u.pathname === '/get') return; // a shared win link: just open the app where it is
  const to = 'https://' + location.host + u.pathname + u.search;
  if (to !== location.href) location.href = to;
}
if (NATIVE_APP) {
  const A = capPlugin('App');
  if (A) {
    A.addListener('appUrlOpen', e => appGameLink(e && e.url));
    if (A.getLaunchUrl) A.getLaunchUrl().then(r => { if (r && r.url && !sessionStorage.getItem('rb-launch')) { try { sessionStorage.setItem('rb-launch', '1'); } catch (e) {} appGameLink(r.url); } }).catch(() => {});
  }
}
// Google's test phones (Play pre-launch checks, app 1.0.20+) are left out of the stats: ask the app before connecting
(async () => {
  if (store.get('rb-test')) sock.auth.test = 1;
  else if (NATIVE_APP) {
    const ir = capPlugin('InstallRef');
    const wait = p => Promise.race([p, new Promise(res => setTimeout(() => res(null), 1500))]).catch(() => null);
    // Two signs: the Test Lab setting (Android blocks reading it on new phones, so it never fired), or (Dec 20 2026)
    // a brand-new phone whose app did not come from the Play Store: Google says "google-play / organic" with no
    // install time. Every real Play install has one; every phone like that so far was Google's robot on an upload day.
    const [lab, ref] = await Promise.all([ir && ir.testLab ? wait(ir.testLab()) : null, ir && ir.get && freshPhone ? wait(ir.get()) : null]);
    const notPlay = ref && !(+ref.at) && /utm_source=google-play/.test(ref.ref || '') && /utm_medium=organic/.test(ref.ref || '');
    if ((lab && lab.testLab) || notPlay) { store.set('rb-test', '1'); sock.auth.test = 1; }
  }
  if (!RP_ID) sock.connect();
})();
if (!RP_ID) initAuth();
if (!RP_ID) pushInit();
