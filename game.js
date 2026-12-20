// Patta Party game engine. The server is the referee: it holds every hand, checks every move,
// runs bots for empty or idle seats, and sends each player only what they are allowed to see.

const crypto = require('crypto');
const DECL = require('./declare');
const SUITS = ['S', 'H', 'C', 'D'];
const SYM = { S: '♠', H: '♥', D: '♦', C: '♣' };
const SNAME = { S: 'Spades', H: 'Hearts', D: 'Diamonds', C: 'Clubs' };
const RL = r => ({ 11: 'J', 12: 'Q', 13: 'K', 14: 'A' })[r] || String(r);
// Bot names by the table creator's country (from the phone's time zone), each with its character picture (public/avatars/<n>.svg)
const BOT_SETS = {
  pk: [['Sana', 2], ['Bilal', 1], ['Hira', 3], ['Usman', 4], ['Zara', 5], ['Hamza', 6], ['Maham', 7], ['Ali', 0], ['Ayesha', 8], ['Omar', 9], ['Kaka', 10], ['Khala', 11]],
  in: [['Priya', 2], ['Rahul', 0], ['Ayesha', 3], ['Karan', 4], ['Neha', 5], ['Arjun', 6], ['Pooja', 7], ['Vikram', 1], ['Anjali', 8], ['Rohan', 9], ['Kaka', 10], ['Mausi', 11]],
  bd: [['Riya', 2], ['Sakib', 1], ['Nusrat', 3], ['Arif', 4], ['Mim', 5], ['Tanvir', 6], ['Farhana', 7], ['Rafi', 0], ['Tania', 8], ['Imran', 9], ['Kaka', 10], ['Khala', 11]],
};
const BOT_NAMES = BOT_SETS.pk.map(b => b[0]);
const TARGET = 52;
const SPEED = Number(process.env.RB_SPEED) || 1; // test hook: 0.1 runs ten times faster
const PACE = { bot: 800 * SPEED, trick: 1300 * SPEED, trump: 1800 * SPEED, deal: 700 * SPEED };
const TURN_MS = { bid: 20000, trump: 20000, play: 8000 };
// New players (Nov 26 2026, manager): extra turn time and no auto-away for missed turns, cut down step by step as they play more hands.
// [hands played up to, card ms, bid/trump ms, missed turns before away]. From 30 hands on: normal (TURN_MS, away after 2).
const EASE_STEPS = [[10, 15000, 30000, Infinity], [20, 12000, 25000, 3], [30, 10000, 22000, 3]];
function turnRule(hands) {
  const st = EASE_STEPS.find(s => hands < s[0]);
  return st ? { ms: { play: st[1], bid: st[2], trump: st[2] }, miss: st[3] } : { ms: TURN_MS, miss: 2 };
}
const KHUL_MS = { play: 20000, bid: 30000, trump: 30000, go: 20000 }; // go: after a sweep, continue for all 13 or end // Khul: more thinking time (manager, Dec 14 2026: 26 cards to plan with)
// Auto-play (manager, Dec 18 2026): Classic games only. When a real player must follow suit but none of their cards in
// that suit can beat the card winning the trick, the game plays their lowest one after a 1-2s pause (looks like a normal
// play, so it gives nothing away). They can still tap another card in that time. Each player can turn it off (profile
// sheet). Khul Classic too (manager, same day): the bid winner doesn't have to tap the open hand's obvious card.
// Joker games too (manager, same day, "middle path"): the only allowed card always; the lowest card only once every
// joker of the hand has been played (before that a low card can still duck under a joker, so the player decides).
// TO REVERSE: set AUTO_PLAY to false and deploy.
const AUTO_PLAY = true;
// Declare victory and Game decided (manager, Dec 19 2026). Declare: the player on lead whose own cards (Khul bid winner:
// both his hands) win every trick the team still needs in ANY order, 100% (declare.js), gets a Declare button; the other team's real
// players Allow or Don't allow (bots allow; silence = allow). Game decided: last hand of a Quick/Normal game, once even
// the best result can't bring the losing team level, every real player is asked End game / Keep playing (silence = end).
// VOTE_MS: time to answer both (manager: start with 10s, shorten if it feels too long). TO REVERSE: DECLARE / GAME_DECIDED = false.
const DECLARE = true, GAME_DECIDED = true, VOTE_MS = 10000;
const KAKA_CHANCE = 0.5; // Kaka sits in about half the games (at closed testers' tables)
const KHUL_EXPERTS = 'Khul is for expert players. Unlock Joker mode to play it.';
const HIDE_AWAY_MS = 10000, AWAY_SWAP_MS = +process.env.RB_AWAY_SWAP_MS || 180000; // away after 10s out of the app; seat to the waiting list after 3 min away
const HAND_END_MS = 9000 * SPEED;

const isJ = c => c.s === 'J';
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

function buildDeck(n, joker = false) {
  const decks = n === 4 ? 1 : 2, out = []; let id = 0;
  for (let d = 0; d < decks; d++) {
    for (const s of SUITS) for (let r = 2; r <= 14; r++) {
      if (n === 6 && r <= 4) continue;
      if (!joker && n === 6 && r === 5 && s === 'D') continue; // classic 6p: drop both 5♦
      if (joker && n === 6 && r === 5 && d === 0) continue;     // joker 6p: drop one 5 of each suit
      if (joker && n !== 6 && r === 2 && s === 'C') continue;    // joker 4p/8p: drop 2♣ per deck
      out.push({ id: id++, s, r });
    }
    if (joker) out.push({ id: id++, s: 'J', r: 0 });
  }
  return out;
}

function power(cards, trump) {
  let p = 0, tc = 0;
  for (const c of cards) {
    if (c.s === trump) { tc++; p += 0.45 + (c.r - 2) / 12 * 0.9; }
    else p += c.r === 14 ? 1 : c.r === 13 ? 0.45 : c.r === 12 ? 0.15 : 0;
  }
  return p + Math.max(0, tc - cards.length / 4) * 0.45;
}
const calCache = {};
function calibrate(n, joker) {
  const k = n + ':' + joker;
  if (calCache[k]) return calCache[k];
  const base = buildDeck(n, joker), avg = {};
  for (const h of [5, 9, 13]) { let sum = 0; const N = 400; for (let i = 0; i < N; i++) sum += power(shuffle(base.slice()).slice(0, h), 'S'); avg[h] = sum / N; }
  return (calCache[k] = avg);
}
function perms(a) { if (a.length < 2) return [a]; return a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map(p => [x, ...p])); }

class Abort extends Error {}

class Table {
  constructor(code, { n, joker, hostId, limit, pub, swap, region, khul }, io) {
    this.code = code; this.io = io; this.pub = !!pub; // pub: listed in Open tables on the home screen
    this.swap = !!swap && !pub; // link-only tables: a human bidder who fails swaps out for the first person on the waiting list
    this.waitList = [];        // audience waiting for a seat (player ids, first in line first)
    this.n = n; this.joker = !!joker; this.hostId = hostId; this.createdAt = Date.now();
    this.khul = !!khul && n === 4; // Khul mode (testers' beta, Dec 2026): 4 players only for now
    this.limit = [0, 6, 10].includes(limit) ? limit : 10; // hand limit: 6 quick, 10 normal, 0 = no limit
    this.alive = true; this.running = false; this.phase = 'lobby';
    this.bots = BOT_SETS[region] || BOT_SETS.pk;
    const names = shuffle(this.bots.map(b => b[0]).filter(n => n !== 'Kaka')); // Kaka only joins when a closed tester sits (kakaSeat)
    this.seats = Array.from({ length: n }, (_, i) => ({ pid: null, name: names[i], bot: true }));
    this.clients = new Map(); // socket.id -> {socket, pid}
    this.voice = new Map();   // socket.id -> {pid, muted} for people in voice chat
    this.chatLog = [];        // last 50 text messages
    this.players = new Map(); // pid -> {name, seat, connected}
    this.pending = null;
    this.lastActive = Date.now();
    this.G = null;
    this.waitNext = null;
    this.guided = false;      // guided practice: coach tips (whole game while playing alone with bots)
    this.hold = null;         // coach bubble open: the game waits until the player taps "Got it"
  }

  // ---------- membership ----------
  addClient(socket, pid, name, opts = {}) {
    const wasHere = [...this.clients.values()].some(x => x.pid === pid);
    this.clients.set(socket.id, { socket, pid });
    let p = this.players.get(pid);
    if (p) { p.connected = true; p.name = name || p.name; if (p.seat != null) { this.seats[p.seat].name = p.name; } }
    else { p = { name, seat: null, connected: true }; this.players.set(pid, p); }
    socket.join(this.code);
    this.touch();
    if (p.away === 'hidden') { p.away = null; p.missed = 0; } // back in the app after a reconnect
    this.checkResume();
    if (p.seat == null && this.phase === 'lobby' && !opts.noAutoSeat && !this.noKhul(pid)) {
      // Joining before the game starts: take the first empty seat (they can still move)
      const free = this.seats.findIndex(s => s.bot);
      if (free >= 0) { this.sit(pid, free); return; }
    }
    if (p.seat == null && this.phase !== 'lobby' && !wasHere) {
      this.fx('watch', { text: `${p.name} joined as audience`, except: pid });
    }
    this.broadcast();
  }
  removeClient(socketId) {
    const c = this.clients.get(socketId); if (!c) return;
    this.clients.delete(socketId);
    if (this.voice.delete(socketId)) this.io.to(this.code).emit('voice:left', socketId);
    const stillHere = [...this.clients.values()].some(x => x.pid === c.pid);
    const p = this.players.get(c.pid);
    if (p && !stillHere) {
      p.connected = false;
      if (p.seat != null && this.pending && this.pending.seat === p.seat) this.pending.timeoutSoon();
      if (this.voting) this.voting.check(); // a voter left: the others decide
      if (c.pid === this.hostId) this.passHost();
    }
    this.broadcast();
  }
  passHost() {
    for (const [pid, p] of this.players) if (p.connected && p.seat != null) { this.hostId = pid; return; }
    for (const [pid, p] of this.players) if (p.connected) { this.hostId = pid; return; }
  }
  humansConnected() { return [...this.players.values()].some(p => p.connected); }
  touch() { this.lastActive = Date.now(); }

  sit(pid, seat) {
    const p = this.players.get(pid); if (!p) return 'Not in this table';
    if (!(seat >= 0 && seat < this.n)) return 'No such seat';
    if (this.noKhul(pid)) return KHUL_EXPERTS;
    const s = this.seats[seat];
    if (s.pid && s.pid !== pid) {
      const other = this.players.get(s.pid);
      if (other && other.connected) return 'Seat taken';
    }
    if (this.lockedOut(pid, seat)) return 'You can only sit with your own team until this game ends';
    if (p.seat != null && p.seat !== seat) {
      if (this.phase !== 'lobby') return 'You already have a seat';
      this.freeSeat(p.seat);
    }
    if (s.pid && s.pid !== pid) { const other = this.players.get(s.pid); if (other) other.seat = null; }
    const tookFrom = this.phase !== 'lobby' && s.bot ? s.name : null;
    s.pid = pid; s.bot = false; s.name = p.name; p.seat = seat;
    if (this.phase === 'game') this.lockTeam(pid, seat);
    this.waitList = this.waitList.filter(x => x !== pid);
    this.checkResume();
    if (tookFrom && !this.quietSit) this.fx('watch', { text: `${p.name} took over ${tookFrom}'s seat`, except: pid });
    this.touch(); this.broadcast();
    return null;
  }
  forget(pid) {
    this.waitList = this.waitList.filter(x => x !== pid);
    if ([...this.clients.values()].some(c => c.pid === pid)) return;
    const p = this.players.get(pid); if (p && p.seat == null) this.players.delete(pid);
    this.broadcast();
  }
  // Team lock (Nov 24 2026): once someone plays for a team in a game, they can't come back on the other team
  // until that game ends (stops: leave, rejoin on the winning team, bid 13, swap back). Keyed by player id,
  // Google account and name, so a second phone, signing in or re-joining doesn't reset it.
  lockKeys(pid) {
    const p = this.players.get(pid), id = this.idOf ? this.idOf(pid) : null, nm = p && String(p.name || '').trim().toLowerCase();
    return ['p:' + pid, id && 'u:' + id, nm && nm !== 'player' && 'n:' + nm].filter(Boolean);
  }
  lockTeam(pid, seat) { if (!this.teamLock) this.teamLock = new Map(); for (const k of this.lockKeys(pid)) if (!this.teamLock.has(k)) this.teamLock.set(k, seat % 2); }
  lockedTeam(pid) { if (!this.teamLock || this.phase !== 'game') return null; for (const k of this.lockKeys(pid)) if (this.teamLock.has(k)) return this.teamLock.get(k); return null; }
  lockedOut(pid, seat) { const t = this.lockedTeam(pid); return t != null && seat % 2 !== t; }
  // First free bot seat this person may take (own team only if locked)
  freeSeatFor(pid) { if (this.noKhul(pid)) return -1; return this.seats.findIndex((s, i) => s.bot && !this.lockedOut(pid, i)); }
  // Khul is for experts (manager, Dec 16 2026): only players with Joker unlocked (skill 2) sit at a Khul table; others can watch
  noKhul(pid) { return !!(this.khul && this.skillOf && this.skillOf(pid) < 2); }
  // Same person on a second phone or app (e.g. WhatsApp's browser): the seat they could take over
  sameNameSeat(pid) {
    const p = this.players.get(pid); if (!p || p.seat != null) return -1;
    const nm = String(p.name || '').trim().toLowerCase(); if (!nm) return -1;
    return this.seats.findIndex(s => {
      if (s.bot || !s.pid || s.pid === pid || String(s.name).trim().toLowerCase() !== nm) return false;
      const other = this.players.get(s.pid);
      return this.phase === 'lobby' || !(other && other.connected); // never take a seat from someone playing right now
    });
  }
  takeOver(pid, seat) {
    const p = this.players.get(pid), s = this.seats[seat]; if (!p || !s || s.bot) return 'No such seat';
    if (this.noKhul(pid)) return KHUL_EXPERTS;
    if (p.seat != null) this.freeSeat(p.seat);
    const old = this.players.get(s.pid); if (old) old.seat = null;
    if (this.hostId === s.pid) this.hostId = pid;
    s.pid = pid; s.name = p.name; p.seat = seat;
    this.checkResume(); this.touch(); this.broadcast();
    return null;
  }
  freeSeat(seat) {
    const s = this.seats[seat]; const p = s.pid && this.players.get(s.pid);
    if (p) p.seat = null;
    s.pid = null; s.bot = true; s.name = this.botName(seat);
  }
  // Mute id: a short code for a person (their account if signed in, else their player id), so players can mute them on their own phone
  midOf(pid) {
    if (!pid) return null;
    const id = this.idOf ? this.idOf(pid) : null, k = id ? 'u:' + id : 'p:' + pid;
    if (!this.mids) this.mids = new Map();
    let m = this.mids.get(k); if (!m) { m = crypto.createHash('sha256').update(k).digest('hex').slice(0, 12); this.mids.set(k, m); }
    return m;
  }
  // ---------- text chat ----------
  chatEntry(m, viewerPid) {
    const vp = viewerPid && this.players.get(viewerPid); const me = vp && vp.seat != null ? vp.seat : -1; const base = me < 0 ? 0 : me;
    return { id: m.id, name: m.pid === viewerPid ? 'You' : m.name, mine: m.pid === viewerPid, mid: this.midOf(m.pid), text: m.text, ts: m.ts,
      seat: m.seat == null ? null : (m.seat - base + this.n) % this.n };
  }
  chat(pid, text) {
    const p = this.players.get(pid); if (!p) return 'Not at this table';
    const clean = String(text || '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (!clean) return null;
    const m = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), pid, name: p.name, seat: p.seat, text: clean, ts: Date.now() };
    this.chatLog.push(m); if (this.chatLog.length > 50) this.chatLog.shift();
    this.touch();
    for (const { socket, pid: vpid } of this.clients.values()) socket.emit('chat', this.chatEntry(m, vpid));
    return null;
  }
  chatHistory(pid) { return this.chatLog.map(m => this.chatEntry(m, pid)); }

  stand(pid) {
    const p = this.players.get(pid); if (!p || p.seat == null) return;
    const seat = p.seat; p.lastSeat = seat; this.freeSeat(seat);
    p.away = null; p.missed = 0; clearTimeout(p.hideTimer);
    if (this.pending && this.pending.seat === seat) this.pending.timeoutSoon();
    if (pid === this.hostId) this.passHost();
    if (this.phase === 'game') this.fillFromWait(seat, p.name);
    this.broadcast();
  }
  // ---------- waiting list (full tables) ----------
  waitingNow() { return this.waitList.filter(id => { const w = this.players.get(id); return w && w.connected && w.seat == null; }); }
  joinWait(pid) {
    const p = this.players.get(pid); if (!p || p.seat != null) return 'You already have a seat';
    if (this.noKhul(pid)) return KHUL_EXPERTS;
    if (this.phase === 'game') { const free = this.freeSeatFor(pid); if (free >= 0) return this.sit(pid, free); }
    if (!this.waitList.includes(pid)) this.waitList.push(pid);
    this.broadcast(); return null;
  }
  leaveWait(pid) { this.waitList = this.waitList.filter(x => x !== pid); this.broadcast(); return null; }
  // A seat became a bot seat during a game: the first connected person in line takes it
  fillFromWait(seat, leftName) {
    if (!this.seats[seat].bot) return false;
    const next = this.waitingNow().find(id => !this.lockedOut(id, seat)); if (!next) return false;
    this.quietSit = true; const err = this.sit(next, seat); this.quietSit = false;
    if (!err) this.fx('watch', { text: `${this.players.get(next).name} takes ${leftName}'s seat` });
    return !err;
  }
  // Swap option: the human bidder whose bid failed goes to the end of the line, the first person in line takes the seat
  swapFailedBidder(seat) {
    const s = this.seats[seat]; if (!this.swap || s.bot || !s.pid) return;
    const next = this.waitingNow().find(id => !this.lockedOut(id, seat)); if (!next) return;
    const out = s.pid, op = this.players.get(out), np = this.players.get(next); if (!op || !np) return;
    this.waitList = this.waitList.filter(x => x !== next); this.waitList.push(out);
    op.seat = null; op.lastSeat = seat;
    s.pid = next; s.name = np.name; np.seat = seat; this.lockTeam(next, seat);
    this.fx('watch', { text: `${np.name} takes ${op.name}'s seat. ${op.name} joins the waiting list` });
    this.broadcast();
  }
  botAv(name) { const b = this.bots.find(b => b[0] === name); return b ? { a: b[1] } : null; }
  botName(seat) {
    const used = new Set(this.seats.map(s => s.name));
    // Random pick (Nov 30 2026): the old fixed order only ever used the first names, so Kaka and Khala never sat at a table
    const free = this.bots.filter(b => !used.has(b[0]) && b[0] !== 'Kaka'); // Kaka only joins at game start (kakaSeat)
    return free.length ? free[Math.floor(Math.random() * free.length)][0] : ('Bot ' + (seat + 1));
  }
  isHuman(seat) {
    const s = this.seats[seat]; if (s.bot || !s.pid) return false;
    const p = this.players.get(s.pid); return !!(p && p.connected && !p.away);
  }
  // ---------- away ----------
  // why: 'button' (tapped Away), 'hidden' (left the app 10s+), 'missed' (2 turns timed out). Back: tap I'm back, or return to the app if 'hidden'.
  setAway(pid, on, why = 'button') {
    const p = this.players.get(pid); if (!p || p.seat == null) return 'You are not seated';
    clearTimeout(p.hideTimer); p.hideTimer = null;
    if (on) {
      if (p.away) return null;
      p.away = why; p.awaySince = Date.now(); p.missed = 0;
      if (this.pending && this.ctrl(this.pending.seat) === p.seat) this.pending.timeoutSoon();
      if (this.voting) this.voting.check(); // an away player counts as agreeing
    } else {
      if (!p.away) return null;
      p.away = null; p.missed = 0;
      this.checkResume();
    }
    this.broadcast(); return null;
  }
  // The app went to the background / came back
  appHidden(pid, hidden) {
    const p = this.players.get(pid); if (!p || p.seat == null) return;
    clearTimeout(p.hideTimer); p.hideTimer = null;
    if (hidden) { if (!p.away) p.hideTimer = setTimeout(() => this.setAway(pid, true, 'hidden'), HIDE_AWAY_MS); }
    else if (p.away === 'hidden') this.setAway(pid, false);
  }
  // Swap rule on + someone waiting: between hands (and at a new game), a player away for 3+ minutes gives the seat to the first in line (they become a watcher)
  checkAwaySwap() {
    if (!this.swap || this.phase !== 'game') return;
    this.seats.forEach((s, seat) => {
      const p = !s.bot && s.pid && this.players.get(s.pid);
      if (!p || !p.away || !p.awaySince || Date.now() - p.awaySince < AWAY_SWAP_MS) return;
      const next = this.waitingNow().find(id => !this.lockedOut(id, seat)); if (!next) return;
      const np = this.players.get(next);
      this.waitList = this.waitList.filter(x => x !== next);
      p.seat = null; p.lastSeat = seat; p.away = null;
      s.pid = next; s.name = np.name; np.seat = seat; this.lockTeam(next, seat);
      this.fx('watch', { text: `${np.name} takes ${p.name}'s seat (away for 3 minutes)` });
    });
    this.checkResume(); this.broadcast();
  }

  // ---------- pacing ----------
  sleep(ms) {
    if (this.G && this.G.rigged) ms *= 1.5; // first coached hand: a little slower, so a new player can follow
    return new Promise((res, rej) => setTimeout(() => this.alive ? res() : rej(new Abort()), ms)).then(() => this.coachWait());
  }

  // ---------- guided practice (coach) ----------
  // Only while one real player is seated (the whole game; only hand 1 is rigged)
  guidedOn() {
    return this.guided && !this.khul && this.G && this.seats.filter((_, i) => this.isHuman(i)).length === 1;
  }
  coachWait() {
    if (!this.hold || !this.guidedOn()) return Promise.resolve();
    return this.hold.p.then(() => { if (!this.alive) throw new Abort(); });
  }
  setHold(on) {
    if (on && !this.hold && this.guidedOn()) {
      let r; const p = new Promise(res => { r = res; });
      const t = setTimeout(() => this.setHold(false), 120000); // never stuck for long
      this.hold = { p, release: () => { clearTimeout(t); r(); } };
    } else if (!on && this.hold) { const h = this.hold; this.hold = null; h.release(); }
  }
  // Hint button (tutorial off, playing alone with bots): the coach's pick for this turn only.
  // Up to 3 hints still count as winning on your own; more and the game won't level you up.
  hint(pid) {
    const p = this.players.get(pid), P = this.pending;
    if (!p || p.seat == null || !P || P.seat !== p.seat || this.pub || this.khul || this.seats.filter((_, i) => this.isHuman(i)).length !== 1) return null;
    this.hintsUsed = (this.hintsUsed || 0) + 1;
    if (this.hintsUsed > 3) this.coachUsed = true;
    try { return { kind: P.kind, hint: this.coachHint(P.seat, P.kind), left: Math.max(0, 3 - this.hintsUsed) }; } catch (e) { return null; }
  }
  coach(pid, msg) {
    const p = this.players.get(pid); if (!p || p.seat == null || !msg) return;
    if (msg.off) { this.guided = false; this.setHold(false); this.broadcast(); return; }
    if (msg.on) { if (!this.pub && !this.khul) { this.guided = true; this.coachUsed = true; this.broadcast(); } return; } // coach back on (private tables; works while you play alone with bots)
    this.setHold(!!msg.hold);
  }
  // First coached hand: bots keep the bidding small so the new player can take it in round 3.
  // Only opponents bid in rounds 1-2 (max 7); in round 3 every bot passes and the new player (last to bid) decides.
  firstBotBid(seat, r) {
    const G = this.G;
    if (!G.rigged || G.newbie == null || G.newbie < 0) return this.botBid(seat, r);
    if (r === 3 || seat % 2 === G.newbie % 2) return null;
    const v = this.botBid(seat, r);
    return v && v <= 7 ? v : null;
  }
  // What the bots would do in this seat, with a short reason code for the coach bubble
  coachHint(seat, kind) {
    const G = this.G, hand = G.players[seat].hand;
    if (kind === 'bid') {
      const keep = G.supportSeat; let v = this.botBid(seat, G.round), safe = false; G.supportSeat = keep;
      // New player's first bid (round 3 of the first hand, after watching): always bid, just over the current bid (max 8)
      if (G.rigged && G.round === 3 && seat === G.newbie && !(G.bid && G.bid.seat % 2 === seat % 2)) {
        const cur = G.bid ? G.bid.value : 5;
        if (cur < 8) v = cur + 1;
      } else if (G.rigged && v) {
        // Winning first hand: bid safely. Never over your own partner, and no higher than needed (max 8)
        const cur = G.bid ? G.bid.value : 5;
        v = G.bid && G.bid.seat % 2 === seat % 2 ? null : Math.min(v, Math.max(7, cur + 1));
        if (v > 8) { v = null; safe = true; }
      }
      const suit = SUITS.slice().sort((a, b) => power(hand, b) - power(hand, a))[0];
      return { v: v || null, safe, suit, partnerHolds: !!(G.bid && G.bid.seat % 2 === seat % 2), oppHolds: !!(G.bid && G.bid.seat % 2 !== seat % 2) };
    }
    if (kind === 'trump') { const keep = G.supportSeat; const s = this.botTrump(seat); G.supportSeat = keep; return { s }; }
    const keep = G.returnTo[seat]; const card = this.botPlay(seat); G.returnTo[seat] = keep;
    const T = G.trump, team = seat % 2;
    let why;
    if (!G.trick.length) why = card.s === T ? 'leadTrump' : this.isBoss(seat, card) ? 'leadBoss' : 'leadLow';
    else if (isJ(card)) why = 'joker';
    else {
      const res = this.trickResult(), cur = this.currentWinner();
      const wins = res.team !== team && !res.flipped && this.beats(card, cur.card);
      if (res.team === team) why = !res.flipped && this.beats(card, cur.card) ? 'secure' : 'partnerWins'; // taking over a beatable card
      else if (wins && card.s === T && G.leadSuit !== T) why = 'cut';
      else if (wins) why = 'win';
      else why = card.s === G.leadSuit ? 'cantWin' : 'throwLow';
    }
    return { id: card.id, why };
  }


  // ---------- text with per-viewer names ----------
  // {n3} name of seat 3, {v3:bid:bids} "You bid" / "Sana bids", {t1} team name, {tl1} lowercase
  fmt(str, me) {
    if (!str) return '';
    const name = s => (s === me ? 'You' : this.seats[s].name);
    const team = t => (me == null || me < 0 ? (t === 0 ? 'Orange team' : 'Blue team') : (t === me % 2 ? 'Your team' : 'Opponents'));
    return str
      .replace(/\{v(\d+):([^:}]*):([^}]*)\}/g, (_, s, a, b) => (+s === me ? 'You ' + a : this.seats[+s].name + ' ' + b))
      .replace(/\{n(\d+)\}/g, (_, s) => name(+s))
      .replace(/\{tl(\d)\}/g, (_, t) => team(+t).toLowerCase())
      .replace(/\{t(\d)\}/g, (_, t) => team(+t));
  }
  // Hand replay (Nov 28 2026): every move of the hand is saved, so it can be played back later (replay.html)
  rec(e) { const G = this.G; if (G && G.rec && !G.rec.res) G.rec.ev.push(e); } // stops once the hand is saved
  log(str) { const G = this.G; G.log.push(str); if (G.log.length > 4) G.log.shift(); }
  setMain(str) { this.G.main = str; }

  // ---------- views ----------
  viewFor(pid) {
    const p = pid && this.players.get(pid);
    const me = p && p.seat != null ? p.seat : -1;
    const base = me < 0 ? 0 : me, n = this.n;
    const rot = s => (s == null || s < 0 ? s : (s - base + n) % n);
    const rotTeam = t => (t - base % 2 + 2) % 2;
    const flip = base % 2 === 1 ? -1 : 1;
    const v = {
      code: this.code, n, joker: this.joker, khul: this.khul, guided: this.guided, coachable: !this.pub && !this.khul && this.seats.filter((_, i) => this.isHuman(i)).length === 1, limit: this.limit, phase: this.phase, me: me < 0 ? null : 0, spectator: me < 0,
      isHost: pid === this.hostId,
      seats: Array.from({ length: n }, (_, i) => {
        const s = this.seats[(i + base) % n];
        const pl = s.pid && this.players.get(s.pid);
        const vc = s.pid && !s.bot ? [...this.voice.entries()].find(([, x]) => x.pid === s.pid) : null;
        return { name: s.name, bot: s.bot, human: !s.bot, mid: !s.bot && s.pid ? this.midOf(s.pid) : null, connected: !!(pl && pl.connected && !pl.away), host: s.pid === this.hostId, real: (i + base) % n,
          voice: vc ? { sid: vc[0], muted: vc[1].muted } : null, lvl: !s.bot && s.pid && this.levelOf ? this.levelOf(s.pid) : null, av: !s.bot && s.pid && this.avOf ? this.avOf(s.pid) : s.bot ? this.botAv(s.name) : null };
      }),
      lobbyNames: [...this.players.values()].filter(x => x.connected && x.seat == null).map(x => x.name),
      paused: !!this.paused,
      away: me >= 0 && this.players.get(pid) ? this.players.get(pid).away || null : null,
      lockTeam: this.lockedTeam(pid), noSit: this.noKhul(pid),
      waiting: this.waitingNow().map(id => this.players.get(id).name), myWait: this.waitingNow().indexOf(pid) + 1, swap: this.swap,
      dup: me < 0 ? (k => (k < 0 ? null : { real: k, name: this.seats[k].name }))(this.sameNameSeat(pid)) : null,
    };
    const G = this.G;
    if (!G) return v;
    Object.assign(v, {
      handNo: G.handNo, decider: !!(this.limit && G.handNo > this.limit), dealer: rot(G.dealer), score: G.score * flip, won: [G.won[base % 2], G.won[1 - base % 2]],
      round: G.round, gphase: G.phase, active: rot(G.active), watchBid: !!(G.rigged && G.newbie === me && G.round < 3), // first hand: watching rounds 1-2
      bid: G.bid ? { value: G.bid.value, seat: rot(G.bid.seat) } : null,
      trump: G.trump, leadSuit: G.leadSuit,
      tricksWon: [G.tricksWon[base % 2], G.tricksWon[1 - base % 2]],
      acts: Object.fromEntries(Object.entries(G.acts).map(([s, a]) => [rot(+s), a])),
      hist: G.hist.map(h => ({ ...h, seat: rot(h.seat) })),
      roundTrump: Object.fromEntries(Object.entries(G.roundTrump).map(([r, t]) => [r, { ...t, seat: rot(t.seat) }])),
      trick: G.trick.map(t => ({ seat: rot(t.seat), card: t.card })), trickNo: (this.trickNo || 0) + 1,
      lastTrick: G.lastTrick ? { k: G.lastTrick.k, cards: G.lastTrick.trick.map(t => ({ seat: rot(t.seat), card: t.card })), to: rot(G.lastTrick.credit), team: rotTeam(G.lastTrick.team), ws: rot(G.lastTrick.show.seat), wid: G.lastTrick.show.id } : null,
      counts: Array.from({ length: n }, (_, i) => G.players[(i + base) % n].hand.length),
      tricks: Array.from({ length: n }, (_, i) => G.players[(i + base) % n].tricks),
      hand: me >= 0 ? G.players[me].hand : [],
      main: this.fmt(G.main, me), log: G.log.map(l => this.fmt(l, me)),
      deadline: G.deadline ? Math.max(0, G.deadline - Date.now()) : 0,
      over: G.over || null,
      open: G.dummy != null ? { seat: rot(G.dummy), hand: G.players[G.dummy].hand } : null, // Khul: the partner's open cards
      jokers: G.joker ? { total: G.n === 4 ? 1 : 2, used: G.played.filter(isJ).length + (G.stuckJ || 0) } : null, // Joker lights on the table (Dec 17 2026)
    });
    if (this.pending && me >= 0 && this.ctrl(this.pending.seat) === me) v.ask = this.pending.seat === me ? this.pending.askView : { ...this.pending.askView, open: true };
    // Declare victory / Game decided boxes (everyone sees them; the seats asked get the buttons)
    const V = this.voting, voteView = (need, kind) => {
      const live = V && V.kind === kind;
      return { need: need.map(s => ({ seat: rot(s), name: this.seats[s].name, yes: live ? V.yes.has(s) : false })),
        mine: !!(live && me >= 0 && need.includes(me) && !V.yes.has(me)), left: live ? Math.max(0, V.until - Date.now()) : 0, total: VOTE_MS * SPEED };
    };
    if (G.decl) { const D = G.decl; v.decl = { seat: rot(D.by), team: rotTeam(D.team), k: D.k, kind: D.kind, cards: D.win, no: D.no != null ? this.fmt(`{n${D.no}}`, me) : null, ok: !!D.ok, ...voteView(D.need, 'decl') }; }
    if (G.gd) { const D = G.gd; v.gd = { lead: rotTeam(D.lead), d: D.d, max: D.max, how: D.how, v: D.v, bidTeam: rotTeam(D.bidTeam), no: D.no != null ? this.fmt(`{n${D.no}}`, me) : null, ...voteView(D.need, 'end') }; }
    if (G.result) v.result = this.resultView(G.result, me, base);
    return v;
  }
  resultView(R, me, base) {
    const rotTeam = t => (t - base % 2 + 2) % 2;
    return {
      title: this.fmt(R.title, me), winner: rotTeam(R.winner), pts: R.pts, contract: R.contract, bidder: this.fmt(`{n${R.bidSeat}}`, me),
      tricks: [R.tricks[base % 2], R.tricks[1 - base % 2]], next: R.next != null ? this.fmt(`{n${R.next}}`, me) : null,
      kind: R.kind, all13: !!R.all13, replay: R.replay || null,
      declared: R.declared ? { by: this.fmt(`{n${R.declared.seat}}`, me), you: R.declared.seat === me, k: R.declared.k, allowed: R.declared.allowed, cards: R.declared.cards } : null, decided: R.decided || null, replays: R.over ? (this.replays || []).map(x => ({ ...x, winner: rotTeam(x.winner) })) : null, over: R.over, byLimit: !!R.byLimit, deciderNext: !!R.deciderNext, endsAt: R.endsAt ? Math.max(0, R.endsAt - Date.now()) : 0, handNo: R.handNo,
    };
  }
  broadcast() {
    for (const { socket, pid } of this.clients.values()) socket.emit('state', this.viewFor(pid));
  }
  fx(type, data = {}) {
    for (const { socket, pid } of this.clients.values()) {
      if (data.except && data.except === pid) continue;
      const p = this.players.get(pid); const me = p && p.seat != null ? p.seat : -1; const base = me < 0 ? 0 : me;
      const rot = s => (s == null || s < 0 ? s : (s - base + this.n) % this.n);
      const d = { ...data }; delete d.except;
      for (const k of ['seat', 'lead', 'credit', 'showSeat']) if (k in d) d[k] = rot(d[k]);
      if ('team' in d) d.team = (d.team - base % 2 + 2) % 2;
      if (d.gameWinner != null) d.gameWinner = (d.gameWinner - base % 2 + 2) % 2;
      if (d.text) d.text = this.fmt(d.text, me);
      if (d.sub) d.sub = this.fmt(d.sub, me);
      socket.emit('fx', { type, ...d });
    }
  }

  // ---------- asking a seat for a move ----------
  // ---------- pause when no real players are left ----------
  hasSeatedHuman() { return this.seats.some((_, i) => this.isHuman(i)); }
  untilHumans() {
    if (this.hasSeatedHuman() || !this.G) return Promise.resolve();
    const G = this.G;
    if (!this.paused) { this.paused = true; this.mainBefore = G.main; G.main = 'Game paused. It continues when a player comes back'; G.deadline = 0; this.broadcast(); }
    return new Promise((res, rej) => { this.resumeFn = res; this.abortWait = () => rej(new Abort()); });
  }
  checkResume() {
    if (this.paused && this.resumeFn && this.hasSeatedHuman()) {
      this.paused = false; if (this.G) this.G.main = this.mainBefore || '';
      const r = this.resumeFn; this.resumeFn = null; this.abortWait = null; r();
    }
  }
  async ask(seat, kind, askView, fallback, valid) {
    await this.untilHumans();
    return this.askNow(seat, kind, askView, fallback, valid);
  }
  askNow(seat, kind, askView, fallback, valid) {
    const G = this.G, cs = this.ctrl(seat); // cs = who decides (Khul: the bid winner plays the open hand)
    G.active = seat;
    if (!this.isHuman(cs)) {
      G.deadline = 0; this.broadcast();
      return this.sleep(PACE.bot).then(() => fallback());
    }
    const guided = this.guidedOn();
    const rule = turnRule(this.handsOf ? this.handsOf(this.seats[cs].pid) : 99); // new players get more time (server sets handsOf)
    const ms = this.khul ? Math.max(rule.ms[kind] || 0, KHUL_MS[kind] || 0) : rule.ms[kind];
    G.deadline = guided ? 0 : Date.now() + ms; // guided practice: no turn timer
    if (guided) { try { askView = { ...askView, hint: this.coachHint(seat, kind) }; } catch (e) { console.error('coach', e); } }
    const auto = kind === 'play' && !askView.declare ? this.autoPick(seat, cs) : null; // can't win: play the lowest card for them (only they see it); not while Declare is offered
    if (auto) askView = { ...askView, auto: auto.id };
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = val => { if (done) return; done = true; clearTimeout(timer); clearTimeout(slowT); clearTimeout(autoT); this.pending = null; G.deadline = 0; if (!this.alive) reject(new Abort()); else resolve(val); };
      const autoT = auto ? setTimeout(() => finish(auto.id), (1000 + Math.random() * 1000) * SPEED) : null; // the normal timer still shows to everyone
      const pl = this.players.get(this.seats[cs].pid);
      const hands = this.handsOf ? this.handsOf(this.seats[cs].pid) : 99;
      const slowT = kind === 'play' && hands >= 30 ? setTimeout(() => { if (!done) this.talkSlow(cs); }, ms * 0.6) : null; // never nag new players
      const timer = guided ? null : setTimeout(() => {
        finish(fallback());
        if (pl && (pl.missed = (pl.missed || 0) + 1) >= rule.miss) this.setAway(this.seats[cs].pid, true, 'missed');
      }, ms);
      this.pending = {
        seat, kind, askView,
        submit: val => { if (!valid(val)) return 'Not allowed'; if (pl) pl.missed = 0; finish(val); return null; },
        timeoutSoon: () => { clearTimeout(timer); setTimeout(() => finish(fallback()), 1200 * SPEED); },
        abort: () => { done = true; clearTimeout(timer); reject(new Abort()); },
      };
      this.broadcast();
    });
  }
  act(pid, kind, value) {
    const p = this.players.get(pid);
    if (!p || p.seat == null) return 'You are not seated';
    if (!this.pending || this.ctrl(this.pending.seat) !== p.seat || this.pending.kind !== kind) return 'Not your turn';
    this.touch();
    return this.pending.submit(value);
  }

  // ---------- Declare victory / Game decided (manager, Dec 19 2026) ----------
  // A vote: the seats asked answer yes / no; one no stops it; silence, leaving or going away counts as yes.
  vote(kind, seats) {
    return new Promise((resolve, reject) => {
      const V = { kind, need: seats.slice(), yes: new Set(), done: false, until: Date.now() + VOTE_MS * SPEED };
      const finish = (ok, no) => { if (V.done) return; V.done = true; clearTimeout(V.t); this.voting = null; if (!this.alive) reject(new Abort()); else resolve({ ok, no }); };
      V.t = setTimeout(() => finish(true, null), VOTE_MS * SPEED);
      V.check = () => { if (!V.done && V.need.every(s => V.yes.has(s) || !this.isHuman(s))) finish(true, null); };
      V.answer = (seat, yes) => {
        if (V.done || !V.need.includes(seat) || V.yes.has(seat)) return 'Nothing to answer';
        if (!yes) { finish(false, seat); return null; }
        V.yes.add(seat); V.check(); if (!V.done) this.broadcast(); return null;
      };
      V.abort = () => { V.done = true; clearTimeout(V.t); this.voting = null; reject(new Abort()); };
      this.voting = V;
      this.broadcast(); // the box was drawn before the vote opened: send it again so the players asked get their buttons
    });
  }
  voteAnswer(pid, yes) {
    const p = this.players.get(pid);
    if (!p || p.seat == null) return 'You are not seated';
    if (!this.voting) return 'Nothing to answer';
    this.touch();
    return this.voting.answer(p.seat, !!yes);
  }
  // The leader's Declare offer: the tricks still needed, won one after another, judged only from what the player sees
  declareOffer(leader) {
    const G = this.G;
    if (!DECLARE || !G || G.phase !== 'play' || G.trick.length || !G.bid || !G.trump || this.guidedOn()) return null;
    const team = leader % 2, bt = G.bid.seat % 2, ot = 1 - bt, v = this.need(), tw = G.tricksWon;
    if (G.declNo && G.declNo[team]) return null; // the other team said no this hand
    if (this.khul && G.go) return null; // Khul: already going for all 13
    let ctrlSeats = [leader], adv = [];
    if (this.khul && G.dummy != null) { if (team === bt) ctrlSeats = [G.bid.seat, G.dummy]; else adv = [G.dummy]; }
    const known = new Set([...ctrlSeats, ...adv]);
    const unknown = [...Array(G.n).keys()].filter(s => !known.has(s));
    const hands = {}, sizes = {};
    for (const s of known) hands[s] = G.players[s].hand;
    for (const s of unknown) sizes[s] = G.players[s].hand.length;
    const pool = unknown.flatMap(s => G.players[s].hand);
    const tries = [];
    if (team === bt) {
      if (this.khul && tw[ot] === 0 && G.lock == null) tries.push({ k: 13 - tw[bt], kind: 'all13' });
      tries.push({ k: v - tw[bt], kind: tw[ot] === 0 ? 'sweep' : 'made' });
    } else tries.push({ k: 14 - v - tw[ot], kind: !this.khul && tw[bt] === 0 ? 'whitewash' : 'broken' });
    for (const t of tries) {
      if (t.k < 2) continue; // one trick left: just play it
      const res = DECL.plan({ n: G.n, trump: G.trump, hands, ctrl: ctrlSeats, adv, unknown, sizes, pool, lead: leader, k: t.k });
      if (res) return { ...t, team, seat: leader, by: this.ctrl(leader), win: res.win, sure: res.sure, ctrlSeats, adv };
    }
    return null;
  }
  // Declared: show the cards to everyone, the other team's real players allow it (or not)
  async declareRun(o) {
    const G = this.G;
    const voters = this.seats.map((_, i) => i).filter(i => i % 2 !== o.team && this.isHuman(i));
    G.active = -1; G.deadline = 0;
    G.decl = { ...o, need: voters, no: null, ok: false };
    this.log(`{v${o.by}:declare:declares} victory`);
    G.main = `{n${o.by}} declares victory`;
    this.broadcast(); this.fx('declare', { seat: o.by });
    let r = { ok: true, no: null };
    if (voters.length) r = await this.vote('decl', voters);
    else await this.sleep(2200 * SPEED); // only bots on the other team: they allow (the cards stay up a moment)
    if (!r.ok) {
      G.declNo = { ...(G.declNo || {}), [o.team]: true };
      G.decl.no = r.no; this.log(`{v${r.no}:don't:doesn't} allow it. Play on`);
      G.main = `{n${r.no}} didn't allow it. Play on`;
      this.broadcast(); await this.sleep(1800 * SPEED);
      G.decl = null; this.broadcast();
      return false;
    }
    G.decl.ok = true; this.broadcast();
    await this.sleep(1200 * SPEED);
    const allowed = voters.filter(s => this.seats[s] && !this.seats[s].bot).map(s => this.seats[s].name);
    G.tricksWon[o.team] += o.k; G.players[o.seat].tricks += o.k;
    G.declared = { seat: o.by, k: o.k, allowed, cards: o.win };
    this.rec({ t: 'c', s: o.by, k: o.k, team: o.team, kd: o.kind, c: o.win.map(c => [c.id, c.s, c.r]) }); // replays show the declare
    G.decl = null;
    return true;
  }
  // Game decided: last hand of a game with a hand limit, and even the losing team's best result can't bring them level
  gameDecided() {
    const G = this.G;
    if (!GAME_DECIDED || !G || !this.limit || G.handNo < this.limit || !G.score || G.gdAsked || G.phase !== 'play' || !G.bid) return null;
    const lead = G.score > 0 ? 0 : 1, trail = 1 - lead, d = Math.abs(G.score), bt = G.bid.seat % 2, v = G.bid.value, tw = G.tricksWon;
    let max, how;
    if (trail === bt) {
      if (tw[1 - bt] === 0) { max = this.khul ? 52 : 2 * v; how = this.khul ? 'all13' : 'sweep'; }
      else { max = v; how = 'made'; }
    } else if (!this.khul && tw[bt] === 0) { max = 4 * v; how = 'whitewash'; }
    else { max = 2 * v; how = 'broken'; }
    return max < d ? { lead, d, max, how, v, bidTeam: bt } : null; // equal = level = a decider hand, so not decided
  }
  async gameDecidedCheck() {
    const G = this.G, gd = this.gameDecided();
    if (!gd) return false;
    const voters = this.seats.map((_, i) => i).filter(i => this.isHuman(i));
    G.active = -1; G.deadline = 0;
    G.gd = { ...gd, need: voters, no: null };
    G.main = 'Game decided';
    this.broadcast(); this.fx('decided', {});
    let r = { ok: true, no: null };
    if (voters.length) r = await this.vote('end', voters);
    else await this.sleep(2200 * SPEED);
    if (r.ok) return true;
    G.gdAsked = true; G.gd.no = r.no;
    G.main = `{n${r.no}} wants to keep playing`;
    this.broadcast(); await this.sleep(1800 * SPEED);
    G.gd = null; this.broadcast();
    return false;
  }
  endDecided() {
    const G = this.G, gd = G.gd, L = gd.lead;
    G.phase = 'done'; G.trick = []; G.leadSuit = null; G.active = -1; G.deadline = 0;
    const title = `Game decided. {t${L}} won the game`;
    G.main = title;
    G.result = { title, winner: L, pts: 0, kind: 'decided', all13: false, contract: `${G.bid.value} ${SYM[G.trump]}`, bidSeat: G.bid.seat, tricks: G.tricksWon.slice(), next: null, over: true,
      byLimit: true, deciderNext: false, endsAt: 0, handNo: G.handNo, decided: { d: gd.d, max: gd.max, how: gd.how } };
    G.over = { winner: L }; this.phase = 'over'; G.gd = null;
    this.log(`Game decided. {tl${L}} win`);
    if (this.onGameDecided) { try { this.onGameDecided(L); } catch (e) { console.error('decided', e); } }
    if (this.onHandEnd) {
      const seats = this.seats.map((st, i) => ({ seat: i, pid: !st.bot && st.pid ? st.pid : null, team: i % 2 }));
      try { this.onHandEnd({ seats, winner: L, kind: 'decided', bidSeat: G.bid.seat, over: true, gameWinner: L, n: this.n, decided: true }); } catch (e) { console.error('progress', e); }
    }
    this.broadcast(); this.fx('handEnd', { team: L, kind: 'decided', over: true, gameWinner: L });
    return true;
  }

  // ---------- game lifecycle ----------
  start(pid) {
    if (pid !== this.hostId) return 'Only the host can start';
    if (this.running) return 'Already running';
    this.newGame();
    return null;
  }
  newGame() {
    this.coachUsed = !!this.guided; // a win only levels you up if the tutorial was off the whole game
    this.hintsUsed = 0; this.replays = []; this.gameId = Math.random().toString(36).slice(2, 12) + Date.now().toString(36); this.gameAt = Date.now(); // My last games
    this.G = {
      n: this.n, joker: this.joker, avg: calibrate(this.n, this.joker), fullDeck: buildDeck(this.n, this.joker), played: [], players: Array.from({ length: this.n }, () => ({ hand: [], tricks: 0 })),
      dealer: Math.floor(Math.random() * this.n), score: 0, won: [0, 0], handNo: 1,
      bid: null, trump: null, acts: {}, trick: [], leadSuit: null, tricksWon: [0, 0], phase: 'deal', active: -1, log: [], round: 0,
      hist: [], roundTrump: {}, main: '', deadline: 0, over: null, result: null,
    };
    this.phase = 'game'; this.running = true;
    this.kakaSeat(); this.lastTalk = 0;
    { const x = Math.random(); this.kakaLeft = x < 0.45 ? 0 : x < 0.9 ? 1 : 2; } // ~0.65 Kaka mistakes per game
    this.teamLock = new Map(); this.seats.forEach((s, i) => { if (!s.bot && s.pid) this.lockTeam(s.pid, i); });
    this.checkAwaySwap();
    if (this.onGameStart) { try { this.onGameStart(); } catch (e) { console.error('stats', e); } }
    this.run(); this.talkStart();
  }
  async run() {
    try { while (this.alive) { await this.untilHumans(); const over = await this.playHand(); if (over) break; } }
    catch (e) { if (!(e instanceof Abort)) console.error('table', this.code, e); }
    this.running = false;
  }
  destroy() {
    this.alive = false;
    this.setHold(false);
    if (this.abortWait) this.abortWait();
    if (this.pending) this.pending.abort();
    if (this.voting) this.voting.abort();
    if (this.waitNext) this.waitNext();
  }

  // ---------- rules ----------
  need() { return Math.max(7, this.G.bid.value); }
  // Khul: once the bid winner's partner has opened their cards, the bid winner plays them
  ctrl(seat) { const G = this.G; return this.khul && G && G.dummy != null && G.bid && seat === G.dummy ? G.bid.seat : seat; }
  beats(c, b) { if (c.s === b.s) return c.r >= b.r; return c.s === this.G.trump; }
  currentWinner() { const G = this.G; let w = G.trick[0]; for (let i = 1; i < G.trick.length; i++) if (!isJ(G.trick[i].card) && this.beats(G.trick[i].card, w.card)) w = G.trick[i]; return w; }
  jokerCount() { return this.G.trick.filter(t => isJ(t.card)).length; }
  trickResult() {
    const G = this.G, w = this.currentWinner();
    const jokers = G.trick.filter(t => isJ(t.card));
    // Two jokers cancel: the highest card takes the trick, but the second joker player leads next
    if (jokers.length >= 2) { const j2 = jokers[jokers.length - 1]; return { team: w.seat % 2, lead: j2.seat, show: w, credit: w.seat, flipped: false, second: true }; }
    if (!jokers.length) return { team: w.seat % 2, lead: w.seat, show: w, credit: w.seat, flipped: false };
    const jt = G.trick.find(t => isJ(t.card)), team = 1 - w.seat % 2;
    const key = c => (c.s === G.trump ? 2 : c.s === G.leadSuit ? 1 : 0) * 100 + c.r;
    let best = null; for (const t of G.trick) { if (t.seat % 2 !== team || isJ(t.card)) continue; if (!best || key(t.card) >= key(best.card)) best = t; }
    // The joker thrower gets the trick (unless the joker flipped it away from their own team)
    return { team, lead: jt.seat, show: jt, credit: jt.seat % 2 === team ? jt.seat : (best || jt).seat, flipped: true };
  }
  // Auto-play pick (null = the player decides): the only card they are allowed to play (last card of the led suit,
  // or the last card in hand), else the lowest card of the led suit when none of them can win the trick
  autoPick(seat, cs) {
    const G = this.G;
    if (!AUTO_PLAY || this.guidedOn()) return null; // Classic and Joker (Khul too: also the open hand); not the coached game
    if (this.autoOff && this.autoOff(this.seats[cs].pid)) return null; // the player turned it off
    const legal = this.legalCards(G.players[seat].hand);
    if (legal.length === 1) return legal[0]; // only one choice (manager, Dec 18 2026): even if it wins the trick
    if (!G.trick.length) return null;
    if (G.joker && G.players.some(p => p.hand.some(isJ))) return null; // Joker game: lowest card only once all jokers are out
    const mine = G.players[seat].hand.filter(c => c.s === G.leadSuit);
    if (!mine.length) return null; // no card of that suit: cut or throw is a real choice
    const cur = this.currentWinner();
    if (mine.some(c => this.beats(c, cur.card))) return null; // could still win it
    return mine.reduce((a, c) => (c.r < a.r ? c : a));
  }
  legalCards(hand) {
    const G = this.G;
    if (!G.leadSuit) { const nj = hand.filter(c => !isJ(c)); return nj.length ? nj : hand; }
    const f = hand.filter(c => c.s === G.leadSuit); return f.length ? f : hand;
  }

  // ---------- bot table talk (Nov 30 2026, manager; closed testers only for now) ----------
  // Bots react to what just happened: game start, a cut or big win, a high bid, the hand result, a slow real player.
  // "A little": ordinary moments rarely, big moments (sweep, bid broken, game over) nearly always; one bot line at a time.
  talkOn() { return this.testerHere() && !this.guidedOn(); }
  botsOf(team, not) { return this.seats.map((s, i) => s.bot && (team == null || i % 2 === team) && i !== not ? i : -1).filter(i => i >= 0); }
  botTalk(seats, chance, lines, emo, big = false) {
    if (!this.talkOn() || !seats.length || Math.random() >= chance) return false;
    const now = Date.now(); if (now - (this.lastTalk || 0) < (big ? 2500 : 7000) * SPEED) return false;
    this.lastTalk = now;
    const seat = seats[Math.floor(Math.random() * seats.length)], text = lines ? lines[Math.floor(Math.random() * lines.length)] : null;
    setTimeout(() => {
      const st = this.seats[seat]; if (!st || !st.bot || !this.alive) return;
      if (emo && (!text || Math.random() < 0.5)) { this.fx('react', { seat, emo }); this.rec({ t: 'e', s: seat, e: emo }); }
      if (text) this.botChat(seat, text);
    }, (1500 + Math.random() * 1500) * SPEED);
    return true;
  }
  botChat(seat, text) {
    const m = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), pid: 'bot:' + seat, name: this.seats[seat].name, seat, text, ts: Date.now() };
    this.chatLog.push(m); if (this.chatLog.length > 50) this.chatLog.shift();
    for (const { socket, pid: vpid } of this.clients.values()) socket.emit('chat', this.chatEntry(m, vpid));
  }
  kakaTrickEnd() {
    const G = this.G, k = G.kakaLed; G.kakaLed = null; if (!k) return false;
    const mates = G.trick.filter(t => t.seat !== k.seat && t.seat % 2 === k.seat % 2 && !isJ(t.card) && t.card.s === G.trump && t.card.r >= 11);
    if (!mates.length) return false;
    this.lastTalk = Date.now();
    setTimeout(() => { if (this.seats[k.seat] && this.seats[k.seat].name === 'Kaka') this.botChat(k.seat, '1 hi hukum tha, chala diya 😅'); }, 1200 * SPEED);
    return true;
  }
  talkTrick(res) {
    if (this.khul) return; // Khul has its own lines (khulTalk*), no generic trick talk
    if (this.kakaTrickEnd()) return;
    const G = this.G, w = G.trick.find(t => t.seat === res.credit) || res.show, team = res.team;
    const human = !this.seats[res.credit].bot, cut = w && !isJ(w.card) && w.card.s === G.trump && G.leadSuit !== G.trump;
    const mates = this.botsOf(team, res.credit), opps = this.botsOf(1 - team);
    if (res.flipped) return this.botTalk(opps.concat(mates), 0.5, ['Joker ne pura khel palat diya! 😮', 'Ye joker kahan se aa gaya 😮'], '😮');
    if (cut && human) return this.botTalk(mates, 0.5, ['Shabash! 👏', 'Wah, kya kaata hai 🔥', 'Zabardast cut! 🔥'], '👏');
    if (cut) return this.botTalk(opps, 0.25, ['Arre, kaat diya yaar 😮', 'Ye rung kahan chhupa rakha tha 😮'], '😮');
    if (human && w && w.card.r === 14) return this.botTalk(mates, 0.2, ['Achha khela 👍', 'Ikka sahi waqt pe 👏'], '👏');
  }
  talkBid() {
    const G = this.G, b = G.bid; if (!b || b.value < 9) return;
    const bt = b.seat % 2;
    if (!this.botTalk(this.botsOf(1 - bt), 0.6, [`${b.value} ki boli! Dekhte hain kitna dum hai 😏`, `${b.value}? Itna josh! 😮`], '😮'))
      this.botTalk(this.botsOf(bt, b.seat), 0.4, ['Hum hi jeetenge 💪', 'Fikar na karo, saath hain 💪'], '🔥');
  }
  talkHand(winner, kind, over) {
    if (this.khul) return this.khulTalkHand(winner, kind, over);
    const G = this.G, gw = over ? (G.score > 0 ? 0 : 1) : null;
    if (over) {
      if (!this.botTalk(this.botsOf(gw), 0.9, ['GG! Mazaa aa gaya 👏', 'Kya game thi! GG 🔥'], '👏', true))
        this.botTalk(this.botsOf(1 - gw), 0.9, ['GG, agli game humari 😤', 'Achha khele, GG 🙏'], '🙏', true);
      return;
    }
    const L = {
      sweep: [0.9, ['Saaf kar diya 🧹', 'Ek haath bhi nahi diya! 🔥'], '🔥'],
      whitewash: [0.9, ['Whitewash! 😂', 'Ek haath bhi nahi bana unka 😂'], '😂'],
      broken: [0.7, ['Boli tod di! 😂', 'Itni boli? Ab bhugto 😂'], '😂'],
      made: [0.35, ['Ho gaya kaam ✅', 'Boli poori, shabash 👏'], '👏'],
    }[kind];
    if (L && this.botTalk(this.botsOf(winner), L[0], L[1], L[2], true)) return;
    if (kind === 'broken' || kind === 'whitewash') this.botTalk(this.botsOf(1 - winner), 0.4, ['Koi baat nahi, agli baar 💪', 'Patte hi kharab the 😢'], '😢', true);
  }
  talkSlow(seat) { if (this.khul) return; this.botTalk(this.botsOf(1 - seat % 2), 0.15, ['Jaldi karo bhai ⏳', 'Soch soch ke chalo, koi jaldi nahi 😄'], null); }
  talkStart() { if (this.khul) return; this.botTalk(this.botsOf(null), 0.8, ['Salam sab ko 👋', 'Chalo shuru karein! 🃏', 'Aaj to hum hi jeetenge 😎'], '👏', true); }
  // ---------- Khul table talk (manager, Dec 15 2026: generic lines didn't fit Khul) ----------
  // Only real Khul moments, with the actual cards or bid in the line: the bid, the open hand, going for 13, the hand result.
  khulHandInfo(seat) {
    const G = this.G, h = G.players[seat].hand, T = G.trump;
    return { trumps: h.filter(c => c.s === T).length, aces: h.filter(c => c.r === 14).length, kings: h.filter(c => c.r === 13).length };
  }
  khulForced() { const G = this.G, h = G.hist.filter(x => x.v); return h.length === 1 && G.bid.value === 8; } // the forced opening 8 that nobody raised
  khulTalkBid() {
    const G = this.G, b = G.bid, bt = b.seat % 2, human = !this.seats[b.seat].bot;
    if (b.value >= 10) return this.botTalk(this.botsOf(1 - bt), 0.7, [`${b.value} ki boli, partner ke patte dekhe bina? 😮`, `Khul mein ${b.value}! Bada dil hai 😏`], '😮');
    if (human && this.khulForced()) this.botTalk(this.botsOf(1 - bt), 0.35, ['Majboori ki 8 hai, dekhte hain 😏', 'Kisi ne 8 se upar nahi bola, chalo dekhte hain 👀'], '👀');
  }
  khulTalkOpen() {
    const G = this.G, d = G.dummy, bw = G.bid.seat, { trumps, aces, kings } = this.khulHandInfo(d), big = aces + kings;
    const strong = trumps >= 4 || big >= 4, weak = trumps <= 1 && big <= 1;
    const parts = [trumps ? `${trumps} rung` : '', aces ? `${aces} ${aces === 1 ? 'ikka' : 'ikke'}` : ''].filter(Boolean);
    const what = parts.length ? parts.join(' aur ') : 'na rung na ikka';
    if (this.seats[d].bot && !this.seats[bw].bot) { // my open cards, a real player plays them
      const L = strong ? [`${what}, ab aap pe hai 😎`, `Patte ache diye hain, ${what} 💪`] : weak ? ['Maaf karna, patte kamzor hain 🙈', `Sirf ${what}, sambhaal lena 🙏`] : [`${what}, mere patte aap ke hawale 🙏`];
      if (this.botTalk([d], 0.8, L, strong ? '😎' : weak ? '🙈' : '🙏', true)) return;
    } else if (this.seats[bw].bot && !this.seats[d].bot) { // a real player's cards are open and I (bot) play them
      const L = strong ? [`Wah partner, ${what}! 🔥`, 'Kya patte diye hain partner 🔥'] : weak ? ['Partner, patte kuch kamzor hain 😅 koshish karta hoon', `Sirf ${what}... koi baat nahi 💪`] : ['Shukriya partner, ab main sambhaalta hoon 💪', `${what} mil gaye, kaam chal jayega 👍`];
      if (this.botTalk([bw], strong || weak ? 0.8 : 0.45, L, strong ? '🔥' : '💪', true)) return;
    }
    const opps = this.botsOf(1 - bw % 2);
    if (strong) this.botTalk(opps, 0.5, [`Khula haath to khatarnak hai, ${what} 😬`, `${what} khule hain, mushkil hai 😬`], '😬');
    else if (weak) this.botTalk(opps, 0.5, ['Khula haath kamzor hai, mauka hai 😏', 'Partner ne zyada madad nahi ki 😏'], '😏');
  }
  khulTalkGo(go) {
    const G = this.G, bw = G.bid.seat, mate = G.dummy, bt = bw % 2;
    if (!go) return this.botTalk(this.seats[mate].bot ? [mate] : [], 0.5, ['Samajhdari, double le lo 👍', 'Double pakka, shabash 👍'], '👍', true);
    if (this.seats[bw].bot) return this.botTalk([bw], 0.8, ['13 ke liye ja raha hoon! 🔥', 'Ab poore 13 chahiye 😎'], '🔥', true);
    if (!this.botTalk(this.seats[mate].bot ? [mate] : [], 0.6, ['Ja yaar, 52 le aa! 🔥', 'Poore 13! Ho sakta hai 💪'], '🔥', true))
      this.botTalk(this.botsOf(1 - bt), 0.6, ['13? Ek haath to hum le hi lenge 😏', 'Itna lalach? Dekhte hain 😏'], '😏', true);
  }
  khulTalkHand(winner, kind, over) {
    const G = this.G, R = G.result || {}, v = G.bid.value, bt = G.bid.seat % 2, bw = G.bid.seat, mate = G.dummy;
    if (over) {
      const gw = G.score > 0 ? 0 : 1;
      if (!this.botTalk(this.botsOf(gw), 0.9, ['GG! Khul mein maza aa gaya 👏', 'GG! Khula haath, khula khel 🔥'], '👏', true))
        this.botTalk(this.botsOf(1 - gw), 0.9, ['GG, agli Khul humari 😤', 'Achha khele, GG 🙏'], '🙏', true);
      return;
    }
    if (R.all13) {
      if (!this.botTalk(this.botsOf(bt), 0.95, ['52! Ek bhi haath nahi diya 🎉', 'Poore 13! 52 humare 🎉'], '🎉', true))
        this.botTalk(this.botsOf(1 - bt), 0.95, ['13 ke 13! Maan gaye 🙏'], '🙏', true);
      return;
    }
    if (kind === 'sweep' && G.go) { // went for 13 and lost a trick: still double
      if (!this.botTalk(this.botsOf(1 - bt), 0.85, ['Aakhir ek haath le hi liya 😄 13 nahi bane', '13 ka sapna khatam 😄'], '😄', true))
        this.botTalk(this.botsOf(bt), 0.8, ['Double to mil gaya, 13 reh gaya 😅'], '😅', true);
      return;
    }
    if (kind === 'sweep') return this.botTalk(this.botsOf(bt), 0.8, [`${v} ki boli, ek haath bhi nahi diya 🧹`, 'Double le liya 🧹'], '🔥', true);
    if (kind === 'made') return this.botTalk(this.botsOf(bt), 0.35, [`${v} ki boli poori ✅`, `${v} pakki, shabash 👏`], '👏', true);
    // broken
    if (this.seats[mate].bot && !this.seats[bw].bot && this.botTalk([mate], 0.6, ['Sorry partner, mere patte kam the 🙏', 'Mere khule patte madad na kar sake 🙏'], '🙏', true)) return;
    const L = v >= 9 ? [`${v} zyada tha, khula haath bhi na bacha saka 😂`, `${v} ki boli tod di! 😂`] : this.khulForced() ? ['Majboori ki 8 thi, toot gayi 😅', '8 bhi na bani 😂'] : ['Boli tod di! 😂', `${v} bhi na bani 😂`];
    this.botTalk(this.botsOf(1 - bt), 0.7, L, '😂', true);
  }
  // ---------- Kaka, the anari (Nov 30 2026, manager) ----------
  // Kaka makes funny blunders: about 1 move in 4 against a real player, rarely (1 in 12, cards only) as a real player's partner.
  // Never in the guided first hand, and never as a real player's partner when their team is behind near the end.
  kakaRate(seat, kind) {
    const G = this.G, s = this.seats[seat];
    if (!s || !s.bot || s.name !== 'Kaka' || G.rigged) return 0;
    // Dec 1 2026 (manager: not predictable, a surprise once or twice in two or three games): each game gets 0, 1 or 2
    // mistakes (`kakaLeft`, set in newGame), spread over random moves. Also while his team holds the bid, but half as often.
    // No wild bids, no wrong trump (his broken bids cost too much, Nov 30). Never as a real player's partner when behind late.
    if (kind !== 'play' || !(this.kakaLeft > 0)) return 0;
    if (this.teamHasHuman(seat % 2) && this.behind(seat % 2)) return 0;
    return G.bid && G.bid.seat % 2 === seat % 2 ? 1 / 40 : 1 / 20;
  }
  testerHere() { return !!this.isTester && this.seats.some(s => !s.bot && s.pid && this.isTester(s.pid)); }
  // At each game start: Kaka may take a bot seat when a closed tester is seated (half the games, at random; manager Dec 16 2026:
  // he was there every game and his seat couldn't be taken), and leaves when he doesn't come
  kakaSeat() {
    const k = this.seats.findIndex(s => s.bot && s.name === 'Kaka'), on = this.testerHere() && !this.khul && Math.random() < KAKA_CHANCE; // no Kaka at Khul tables (manager, Dec 14 2026)
    if (on && k < 0) { const bots = this.seats.map((s, i) => s.bot ? i : -1).filter(i => i >= 0); if (bots.length) this.seats[bots[Math.floor(Math.random() * bots.length)]].name = 'Kaka'; }
    if (!on && k >= 0) { this.seats[k].name = ''; this.seats[k].name = this.botName(k); }
  }
  // One line that fits the exact mistake, naming the card, said 2-3.5s later while the trick is still on the table
  kakaSays(seat, kind, card) {
    if (Math.random() > 0.6) return; // not after every blunder
    const c = card ? RL(card.r) + SYM[card.s] : '';
    const L = {
      cutOwn: ['Ohh sorry, apna hi kaat diya 🙏', 'Arre, ye to saathi ka haath tha! 🤦', 'Main ne dekha hi nahi ke apna jeet raha hai 🙈'],
      leadTrump1: [`1 hi rung tha, ${c} chal diya 😅`],
      leadTrump: [`Rung tha, socha ${c} chala doon 🤷`, 'Bina wajah rung chal diya 🙈'],
      underCut: ['Ohh, unka rung bara tha, main ne dekha hi nahi 🙈', `Mera ${c} chhota nikla 😅`],
      tinyTrump: [`Itne chhote haath pe ${c} laga diya 🤦`, 'Rung zaya kar diya 😅'],
      onPartner: [`Saathi to jeet raha tha, ${c} kyun daala! 🤦`, `${c} bacha ke rakhna tha 😅`],
      leadBig: [`Socha ${c} chala doon, dekhte hain 😬`, `${c} itni jaldi nahi chalna tha 🙈`],
      letGo: ['Ye haath to mera tha, chhor diya 🙈', 'Ohh, main jeet sakta tha! 😅'],
      wasteBig: [`${c} zaya ho gaya 😬`, `Bekaar mein ${c} daal diya 🤦`],
      overWin: [`Itna bara ${c} lagane ki zaroorat nahi thi 😅`],
      jokerCut: ['Arre kaata tha, mujhe nazar nahi aaya 🙈', 'Arre, apne ne kaata tha! 🤦'],
      jokerAce: [`Acha ${c} hamara tha, dekha nahi 🙈`, 'Acha Ikka hamara tha, dekha nahi 😅'],
      jokerOwn: ['Arre, ye to apna haath tha! 🤦', 'Joker galat jagah chala gaya 😅'],
      bid: ['Josh mein zyada bol diya 😅', 'Dekhna, ab to jeetenge… shayad 🙈'],
      trumpCall: ['Oho, galat rung bol diya 🤦', 'Chashma ghar bhool aaya 👓'],
    };
    const pool = L[kind]; if (!pool) return;
    this.lastTalk = Date.now(); // keep other bots quiet around Kaka's line
    const text = pool[Math.floor(Math.random() * pool.length)];
    setTimeout(() => {
      if (!this.seats[seat] || this.seats[seat].name !== 'Kaka') return;
      const m = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), pid: 'bot:' + seat, name: 'Kaka', seat, text, ts: Date.now() };
      this.chatLog.push(m); if (this.chatLog.length > 50) this.chatLog.shift();
      for (const { socket, pid: vpid } of this.clients.values()) socket.emit('chat', this.chatEntry(m, vpid));
    }, (2000 + Math.random() * 1500) * SPEED);
  }
  kakaBid(seat, r, options) {
    const v = this.firstBotBid(seat, r), G = this.G;
    if (Math.random() >= this.kakaRate(seat, 'bid') || (G.bid && G.bid.seat % 2 === seat % 2)) return v;
    const over = v ? v + 1 : (G.bid ? G.bid.value : 5) + 1; // bids one more than his cards are worth, or bids on a weak hand
    if (!options.includes(over) || over > 9) return v;
    this.kakaSays(seat, 'bid'); return over;
  }
  kakaTrump(seat) {
    const t = this.botTrump(seat), G = this.G;
    if (Math.random() >= this.kakaRate(seat, 'trump') || G.supportSeat === seat) return t;
    const h = G.players[seat].hand, next = SUITS.filter(s => s !== t).sort((a, b) => power(h, b) - power(h, a))[0]; // his second-best suit
    this.kakaSays(seat, 'trumpCall'); return next;
  }
  kakaPlay(seat) {
    const good = this.botPlay(seat), G = this.G;
    const rate = this.kakaRate(seat, 'play'); if (!rate) return good;
    const all = this.legalCards(G.players[seat].hand), T = G.trump, team = seat % 2;
    const legal = all.filter(c => !isJ(c) && c.id !== good.id);
    // Joker on his own team's winning trick (flips it to the opponents). The chance is rare, so take it 1 time in 3.
    const jk = all.find(c => isJ(c));
    if (jk && G.trick.length && !isJ(good) && !this.jokerCount() && Math.random() < 1 / 3) {
      const w = this.currentWinner();
      if (w.seat % 2 === team && w.seat !== seat && !isJ(w.card)) {
        this.kakaLeft--;
        const kind = w.card.s === T && G.leadSuit !== T ? 'jokerCut' : w.card.r === 14 ? 'jokerAce' : 'jokerOwn';
        this.kakaSays(seat, kind, w.card); return jk;
      }
    }
    if (Math.random() >= rate) return good;
    if (!legal.length) return good;
    const ord = cs => cs.slice().sort((a, b) => ((a.s === T) - (b.s === T)) * 100 + (a.r - b.r));
    const high = cs => ord(cs).pop(), low = cs => ord(cs)[0];
    const big = c => c && c.r >= 12; // only Q, K, A count as a visible waste
    let bad = null, kind = null;
    const trumps = legal.filter(c => c.s === T);
    const cur = G.trick.length ? this.currentWinner() : null;
    // Wasted trump: a trump played when it wasn't needed
    if (trumps.length && good.s !== T && Math.random() < 0.4) {
      const t = low(trumps);
      if (!cur) { bad = t; kind = trumps.length === 1 ? 'leadTrump1' : 'leadTrump'; }
      else if (G.leadSuit !== T) {
        if (cur.seat % 2 === team) { bad = t; kind = 'cutOwn'; }
        else if (cur.card.s === T && !this.beats(t, cur.card)) { bad = t; kind = 'underCut'; }
        else if (G.trick.length === G.n - 1 && !this.beats(good, cur.card) && this.beats(t, cur.card) && cur.card.r <= 6) { bad = t; kind = 'tinyTrump'; }
      }
    }
    if (!bad) {
      if (!cur) { const b = high(legal.filter(c => c.s !== T)); if (big(b) && !this.isBoss(seat, b)) { bad = b; kind = 'leadBig'; } }
      else if (cur.seat % 2 === team) {
        const cutOwn = G.leadSuit !== T ? legal.filter(c => c.s === T && this.beats(c, cur.card)) : [];
        if (cutOwn.length) { bad = low(cutOwn); kind = 'cutOwn'; }
        else { const b = high(legal.filter(c => c.s !== T)); if (big(b)) { bad = b; kind = 'onPartner'; } }
      } else {
        const lose = legal.filter(c => !this.beats(c, cur.card)), win = legal.filter(c => this.beats(c, cur.card));
        if (lose.length && this.beats(good, cur.card)) { bad = low(lose); kind = 'letGo'; }   // could win it, lets it go
        else if (lose.length) { const b = high(lose.filter(c => c.s !== T)); if (big(b)) { bad = b; kind = 'wasteBig'; } }
        else if (win.length > 1) { const b = high(win); if (big(b) && b.r - low(win).r >= 3) { bad = b; kind = 'overWin'; } }
      }
    }
    if (!bad || bad.id === good.id) return good;
    // Leading his only trump: wait for the end of the trick; if it pulled a good trump (J or higher) out of a partner,
    // he says the manager's line (Dec 1 2026) '1 hi hukum tha, chala diya' (kakaTrickEnd)
    this.kakaLeft--;
    if (kind === 'leadTrump1') { G.kakaLed = { seat }; return bad; }
    this.kakaSays(seat, kind, bad); return bad;
  }
  // ---------- bots ----------
  botBid(seat, round) {
    const G = this.G, p = G.players[seat], h = p.hand.length, team = G.n / 2, per = 13 / G.n;
    if (G.bid && G.bid.seat === seat) return null;
    // Opponents hold the bid with a trump they have called: be careful
    const oppHolds = G.bid && G.bid.seat % 2 !== seat % 2 && G.trump;
    const oppShows = oppHolds ? Object.values(G.roundTrump || {}).filter(t => t.s === G.trump && t.seat % 2 !== seat % 2).length : 0;
    if (oppHolds) {
      // Strong in their trump suit? Don't take it from them: let them play and break their bid for double points
      const tc = p.hand.filter(c => c.s === G.trump);
      const shareT = power(p.hand, G.trump) / G.avg[h];
      if (shareT >= 1.3 && tc.length >= Math.ceil(h / 4) && tc.some(c => c.r >= 13)) return null;
    }
    // Their trump suit is theirs: judge my strength on my other suits only
    const best = Math.max(...SUITS.filter(s => !oppHolds || s !== G.trump).map(s => power(p.hand, s)));
    const share = best / G.avg[h];
    const mine = per * (1 + (share - 1) * (h / 13));
    let est = mine + (team - 1) * per * 0.95 - [0.6, 0.3, 0.1][round - 1] + (Math.random() - 0.5) * 0.4;
    // Opponents showing the same suit again and again are strong; my partners are likely weaker. Bidding over 8+ needs more.
    if (oppHolds) est -= 0.5 * oppShows + (G.bid.value >= 8 ? 0.6 : 0);
    const cap = [share >= 2.6 ? 7 : 6, 8, 13][round - 1];
    const jk = p.hand.filter(isJ).length;
    const jBonus = jk * (0.3 + 0.5 * Math.max(0, Math.min(1, share - 1)));
    const tricks = Math.floor(est + jBonus);
    const maxBid = tricks >= 7 ? Math.min(cap, tricks) : 5;
    const cur = G.bid ? G.bid.value : 5;
    const partnerHolds = G.bid && G.bid.seat % 2 === seat % 2;
    if (partnerHolds) {
      // Never raise over partner's bid in the same round they made it (a later round is fine)
      const bidRound = (G.hist.filter(x => x.v).pop() || {}).r;
      if (round === 1 || bidRound === round) return null;
      const tc = p.hand.filter(c => c.s === G.trump);
      const shareT = power(p.hand, G.trump) / G.avg[h];
      const needS = round === 2 ? 1.35 : 1.6;
      if (cur < cap && shareT >= needS && tc.length >= Math.ceil(h / 4) && tc.some(c => c.r >= 13)) { G.supportSeat = seat; return cur + 1; }
      if (maxBid < cur + 2) return null;
    }
    const v = maxBid > cur ? Math.max(6, cur + 1) : null;
    return this.endBid(seat, round, v, tricks, share, cur);
  }
  // ---------- end of game: far behind in the last hands ----------
  // Our team behind in the last 3 hands of a game with a hand limit: the gap to close, hands left, and points needed per hand
  behind(team) {
    const G = this.G; if (!this.limit || !G) return null;
    const left = G.handNo > this.limit ? 1 : this.limit - G.handNo + 1;
    const gap = team === 0 ? -G.score : G.score;
    if (left > 3 || gap <= 0) return null;
    return { left, gap, per: Math.ceil(gap / left) };
  }
  // Far behind: on the last hand any gap a normal bid can't close; with 2-3 hands left, more than about 8 points a hand
  desperate(team) { const e = this.behind(team); return e && (e.left === 1 || e.gap > 8 * e.left) ? e : null; }
  // Far behind: no small "safe" bid that can't change the result. Bid what closes the gap, or a bid whose sweep would,
  // otherwise pass so the opponents take the bid and we try to break it.
  endBid(seat, round, v, tricks, share, cur) {
    const G = this.G, e = this.desperate(seat % 2);
    if (!e || (G.bid && G.bid.seat % 2 === seat % 2)) return v; // normal, or partner holds the bid (don't bid over partner)
    if (v && v >= e.per) return v;
    const maxV = round === 1 ? 7 : 13, need = Math.max(6, cur + 1, e.per);
    // Last hand: losing a stretched bid costs nothing more, so bid what's needed when the cards are close to it
    if (e.left === 1 && need <= maxV && tricks >= 7 && tricks + 1 >= need) return need;
    // Very strong cards: the sweep (double) of a smaller bid closes the gap
    if (v && 2 * v >= e.per && share >= 2.2) return v;
    return null;
  }
  teamHasHuman(team) { return this.seats.some((_, i) => i % 2 === team && this.isHuman(i)); }
  // Play to win every trick (sweep for the bidding team, whitewash for the defenders) while the opponents have no trick:
  // from the start when my sure winners cover the tricks still needed, after 4+ tricks with strong cards,
  // or from the first trick when only a sweep / whitewash can still win the game
  allOut(seat) {
    const G = this.G, team = seat % 2, tw = G.tricksWon;
    if (!G.bid || tw[1 - team] > 0) return false;
    const e = this.behind(team);
    if (e && e.left === 1) {
      const us = G.bid.seat % 2 === team, v = G.bid.value;
      if ((us ? v : 2 * v) < e.gap && (us ? 2 * v : 4 * v) >= e.gap) return true;
    }
    // 8 players: all-bot teams don't (four teammates fighting for one trick tested worse), but bots back a real teammate's sweep / whitewash
    if (G.n === 8 && !this.teamHasHuman(team)) return false;
    const hand = G.players[seat].hand, T = G.trump;
    // From the start: my sure winners (cards nobody can beat) cover every trick our team still needs
    const sure = hand.filter(c => this.isBoss(seat, c)).length;
    const left = G.bid.seat % 2 === team ? this.need() - tw[team] : 14 - this.need() - tw[team];
    if (sure >= left) return true;
    // After 4+ tricks all ours: go for it with strong cards
    if (tw[team] < 4) return false;
    const strong = hand.filter(c => !isJ(c) && (c.s === T || this.isBoss(seat, c))).length;
    return strong >= Math.max(1, Math.ceil(hand.length / 3));
  }
  botTrump(seat) {
    const G = this.G;
    if (G.supportSeat === seat && G.trump) return G.trump;
    const h = G.players[seat].hand; let best = 'S', bp = -1;
    // Just took the bid from the opponents? Avoid their trump suit unless it is far stronger than my next best
    const last = Object.values(G.roundTrump || {}).pop();
    const avoid = G.trump && last && last.seat % 2 !== seat % 2 ? G.trump : null;
    for (const s of SUITS) { if (s === avoid) continue; const p = power(h, s); if (p > bp) { bp = p; best = s; } }
    if (avoid && power(h, avoid) > bp * 1.5) return avoid;
    return best;
  }
  // A card is "boss" when no card that could beat it is still out: no unseen card of the same suit
  // with equal or higher rank (with two decks the identical card played later wins).
  isBoss(seat, c) {
    if (isJ(c)) return false;
    const G = this.G, gone = new Set(G.played.map(x => x.id));
    for (const x of G.players[seat].hand) gone.add(x.id);
    const mate = this.khulMate(seat); if (mate != null) for (const x of G.players[mate].hand) gone.add(x.id); // Khul: our other hand is no threat
    return !G.fullDeck.some(d => d.s === c.s && d.r >= c.r && d.id !== c.id && !gone.has(d.id));
  }
  // ---------- Khul bots (manager, Dec 14 2026: bots should think with the cards they can see) ----------
  khulAI(seat) { return this.khul && this.G && this.G.dummy != null && this.G.bid && !(this.oldKhulBots && this.oldKhulBots.has(seat % 2)); } // oldKhulBots: tests only
  // The bid winner plays both hands, so each of the two "sees" the other
  khulMate(seat) { if (!this.khulAI(seat)) return null; const G = this.G; return seat === G.bid.seat ? G.dummy : seat === G.dummy ? G.bid.seat : null; }
  // A hand this seat's decision can see: the open hand (everyone), and for the bid winner's side the bid winner's own hand
  khulSees(seat, p) { if (!this.khulAI(seat)) return null; const G = this.G; return p === G.dummy || p === this.khulMate(seat) ? G.players[p].hand : null; }
  // Would card c (if it is winning the trick) hold against everyone still to play after me? Known hands are checked card by card,
  // the others by the cards nobody has seen yet (and the suits they are known to be out of).
  khulSafe(seat, c, after) {
    const G = this.G, T = G.trump, lead = G.leadSuit || c.s, team = seat % 2;
    const over = x => !isJ(x) && ((x.s === c.s && x.r > c.r) || (x.s === T && c.s !== T));
    const seen = new Set(G.played.map(x => x.id)); for (const x of G.players[seat].hand) seen.add(x.id);
    for (let p = 0; p < G.n; p++) { const h = this.khulSees(seat, p); if (h) for (const x of h) seen.add(x.id); }
    const unseen = G.fullDeck.filter(d => !seen.has(d.id) && d.id !== c.id);
    for (const p of after) {
      if (p % 2 === team) continue;
      const h = this.khulSees(seat, p);
      if (h) {
        const fol = h.filter(x => x.s === lead), can = fol.length ? fol : h;
        if (can.some(over) || (!fol.length && G.joker && h.some(isJ))) return false;
        continue;
      }
      const outLead = G.voids[p].has(lead) || !unseen.some(x => x.s === lead); // shown out, or every card of the suit is accounted for
      if (!outLead && c.s === lead && unseen.some(x => x.s === lead && x.r > c.r)) return false;
      if (outLead && unseen.some(x => x.s === T && (c.s !== T || x.r > c.r))) return false;
      if (outLead && G.joker && unseen.some(isJ)) return false;
    }
    return true;
  }
  // Following in Khul: keep a winning card of ours, let our other hand win when it surely will, else take it as cheaply as is safe.
  // Returns null to fall back to the normal bot play.
  khulFollow(seat, legal, cur, low0) {
    const G = this.G, T = G.trump, team = seat % 2, mate = this.khulMate(seat), low = cs => this.khulLow(seat, cs) || low0(cs);
    const after = [...Array(G.n - G.trick.length - 1).keys()].map(k => (seat + k + 1) % G.n);
    const cheap = (a, b) => ((a.s === T) - (b.s === T)) * 100 + (a.r - b.r);
    if (cur.seat % 2 === team) {
      if (this.khulSafe(seat, cur.card, after)) return low(legal);
      const over = legal.filter(c => !isJ(c) && this.beats(c, cur.card) && this.khulSafe(seat, c, after)).sort(cheap);
      return over.length ? over[0] : null;
    }
    if (mate != null && after.includes(mate)) {
      const mh = G.players[mate].hand, mf = mh.filter(c => c.s === G.leadSuit), ml = mf.length ? mf : mh;
      // Leave it to our other hand only if its card beats every opponent still to play, also the one playing before it
      if (ml.some(c => !isJ(c) && this.beats(c, cur.card) && this.khulSafe(mate, c, after))) return low(legal);
    }
    const safe = legal.filter(c => !isJ(c) && this.beats(c, cur.card) && this.khulSafe(seat, c, after)).sort(cheap);
    return safe.length ? safe[0] : null;
  }
  // Khul Joker: may the bid winner's side throw its joker now? (manager, Dec 21 2026: the bot bid winner threw its joker although
  // the open hand still to play had high cards; then the open hand had to play its high card and the joker gave the trick away.)
  // With our other hand still to play: no joker when that hand surely takes the trick anyway (keep it for later), and none when
  // that hand can't stay under the top card (one joker gives the trick to the team WITHOUT the highest card).
  khulJokerOk(seat) {
    const G = this.G, mate = this.khulMate(seat); if (mate == null) return true;
    const after = [...Array(G.n - G.trick.length - 1).keys()].map(k => (seat + k + 1) % G.n);
    if (!after.includes(mate)) return true; // our other hand has already played: the normal rule
    const cur = this.currentWinner(), mh = G.players[mate].hand, mf = mh.filter(c => c.s === G.leadSuit);
    const ml = (mf.length ? mf : mh).filter(c => !isJ(c)), under = ml.some(c => !this.beats(c, cur.card));
    // Keep it for later, unless this is its last chance: with 2 cards left a held joker ends up on our own last trick
    if (ml.some(c => this.beats(c, cur.card) && this.khulSafe(mate, c, after))) return G.players[seat].hand.length <= 2 && under;
    return under;
  }
  // Joker with a partner still to play whose cards we can't see (manager, Dec 21 2026, normal Joker games: an opponent led a 2 or 3,
  // the bot next to him threw its joker, then our higher card of that suit reversed it). Only throw it when no partner can be
  // forced over the top card: no card still out beats it in its own suit, or it is a trump on a side-suit trick, or every partner
  // still to play is out of the led suit (they can throw under it).
  jokerPartnerOk(seat) {
    const G = this.G, team = seat % 2, T = G.trump;
    if (this.jokerCount() || this.khulMate(seat) != null) return true; // a joker already down / Khul bid winner's side: khulJokerOk
    const mates = [...Array(G.n - G.trick.length - 1).keys()].map(k => (seat + k + 1) % G.n).filter(p => p % 2 === team);
    if (!mates.length) return true;
    const c = this.currentWinner().card;
    if (c.s === T && G.leadSuit !== T) return true;
    if (mates.every(p => G.voids[p].has(G.leadSuit))) return true;
    const seen = new Set(G.played.map(x => x.id)); for (const x of G.players[seat].hand) seen.add(x.id);
    for (let p = 0; p < G.n; p++) { const h = this.khulSees(seat, p); if (h) for (const x of h) seen.add(x.id); } // Khul defenders see the open hand
    return !G.fullDeck.some(d => d.s === c.s && d.r >= c.r && d.id !== c.id && !seen.has(d.id)); // 2 decks: an identical card played later wins
  }
  // Khul: the card to give up when not trying to win. Following suit: the lowest. Not following: a card that isn't a sure winner
  // (lowest first, trumps last), so our winners stay for later.
  khulLow(seat, cs) {
    const G = this.G, T = G.trump, pool = cs.filter(c => !isJ(c)); if (!pool.length) return null;
    if (G.leadSuit && pool.every(c => c.s === G.leadSuit)) return pool.slice().sort((a, b) => a.r - b.r)[0];
    const side = pool.filter(c => c.s !== T), weak = side.filter(c => !this.isBoss(seat, c));
    const from = weak.length ? weak : side.length ? side : pool;
    return from.slice().sort((a, b) => a.r - b.r)[0];
  }
  // Khul: before cashing a suit, lead a low card to our other hand when its cards there are all winners and it has fewer of them,
  // so its winners take their own tricks instead of falling under ours.
  khulUnblock(seat, mate, hand, s) {
    const G = this.G, mine = hand.filter(c => c.s === s && !isJ(c)), theirs = G.players[mate].hand.filter(c => c.s === s && !isJ(c));
    if (!mine.length || !theirs.length || theirs.length >= mine.length || !theirs.every(c => this.isBoss(mate, c))) return null;
    const lowMine = mine.filter(c => c.r < Math.min(...theirs.map(x => x.r))).sort((a, b) => a.r - b.r);
    return lowMine[0] || null;
  }
  // Leading for the bid winner's side in Khul: draw the opponents' trumps, cash sure winners, lead low to our other hand's winners,
  // or set up a cut in it. Returns null to fall back to the normal lead.
  khulLead(seat, hand) {
    const G = this.G, T = G.trump, mate = this.khulMate(seat); if (mate == null) return null;
    const mh = G.players[mate].hand, of = (h, s) => h.filter(c => c.s === s && !isJ(c));
    const hi = cs => cs.slice().sort((a, b) => b.r - a.r)[0], lo = cs => cs.slice().sort((a, b) => a.r - b.r)[0];
    const known = new Set([...G.played, ...hand, ...mh].map(x => x.id));
    const oppT = G.fullDeck.filter(d => d.s === T && !known.has(d.id)).length;
    const myT = of(hand, T), mT = of(mh, T);
    const opps = [0, 1, 2, 3].filter(p => p % 2 !== seat % 2);
    const unseenIn = s => G.fullDeck.filter(d => d.s === s && !known.has(d.id)).length;
    // Opponents can cut a suit if one has shown out of it, or (by counting) they hold at most one card of it between them
    const oppCuts = s => oppT > 0 && (opps.some(p => G.voids[p].has(s)) || unseenIn(s) <= 1);
    if (oppT > 0 && myT.length + mT.length > oppT) {
      const ub = this.khulUnblock(seat, mate, hand, T); if (ub) return ub;
      if (myT.length && this.isBoss(seat, hi(myT))) return hi(myT);
      if (mT.length && myT.length && this.isBoss(mate, hi(mT))) return lo(myT);
      if (myT.length && myT.length + mT.length >= oppT + 2) return lo(myT); // pull their trumps before our side winners get cut
    }
    const sides = SUITS.filter(s => s !== T && !oppCuts(s));
    for (const s of sides) { const ub = this.khulUnblock(seat, mate, hand, s); if (ub) return ub; }
    const boss = hand.filter(c => !isJ(c) && sides.includes(c.s) && this.isBoss(seat, c)).sort((a, b) => b.r - a.r)[0];
    if (boss) return boss;
    for (const s of sides) {
      const m = hi(of(mh, s)), mine = of(hand, s);
      if (m && mine.length && this.isBoss(mate, m) && mine.every(c => c.r < m.r)) return lo(mine);
    }
    if (mT.length && (oppT === 0 || mT.length < myT.length || !myT.length)) for (const s of SUITS) {
      if (s === T || of(mh, s).length) continue;
      const mine = of(hand, s).filter(c => !this.isBoss(seat, c)); if (mine.length) return lo(mine);
    }
    return null;
  }
  botPlay(seat) {
    const G = this.G, hand = G.players[seat].hand, legal = this.legalCards(hand), T = G.trump, team = seat % 2;
    const nonJ = legal.filter(c => !isJ(c)), jok = legal.find(isJ);
    const lowest = cs => { const pool = cs.filter(c => !isJ(c)); return (pool.length ? pool : cs).slice().sort((a, b) => ((a.s === T) - (b.s === T)) * 100 + (a.r - b.r))[0]; };
    const all = this.allOut(seat);
    if (!G.trick.length) return this.botLead(seat, legal, all);
    const after = G.n - G.trick.length - 1;
    const oppAfter = [...Array(after).keys()].some(k => (seat + k + 1) % G.n % 2 !== team);
    if (G.joker) {
      const eff = this.trickResult();
      const jOk = jok && eff.team !== team && this.khulJokerOk(seat) && this.jokerPartnerOk(seat); // think about our partner first (Dec 21 2026)
      if (jOk && (after === 0 || !nonJ.some(c => c.s === T) || hand.length <= 3)) return jok;
      if (jOk && hand.length <= 8) return jok;
      if (!nonJ.length) return jok;
      if (eff.flipped) return lowest(nonJ);
    }
    const cur = this.currentWinner();
    if (this.khulAI(seat)) { const k = this.khulFollow(seat, legal, cur, lowest); if (k) return k; }
    const leader = G.trick[0].seat, partnerLed = leader % 2 === team && leader !== seat;
    if (cur.seat % 2 === team) {
      if (partnerLed && after > 0 && cur.card.s === G.leadSuit && !this.isBoss(seat, cur.card)) {
        // Partner's card can still be beaten: take over only with a card nobody can beat
        const over = legal.filter(c => c.s === G.leadSuit && this.beats(c, cur.card) && this.isBoss(seat, c)).sort((a, b) => a.r - b.r);
        if (over.length) return over[0];
      }
      if (all && oppAfter && !isJ(cur.card) && !this.isBoss(seat, cur.card)) {
        // Going for every trick: partner's card can still be beaten, so take over with a card nobody can beat
        const over = legal.filter(c => !isJ(c) && (c.s === G.leadSuit || c.s === T) && this.beats(c, cur.card) && this.isBoss(seat, c)).sort((a, b) => ((a.s === T) - (b.s === T)) * 100 + (a.r - b.r));
        if (over.length) return over[0];
      }
      return lowest(legal);
    }
    const winners = legal.filter(c => !isJ(c) && this.beats(c, cur.card));
    if (!winners.length) return lowest(legal);
    const fw = winners.filter(c => c.s !== T).sort((a, b) => a.r - b.r);
    // Partner has already played (or no partner comes after me): it's up to me, so go for the trick
    const partnerPlayed = G.trick.some(t => t.seat % 2 === team);
    const partnerAfter = [...Array(after).keys()].some(k => (seat + k + 1) % G.n % 2 === team);
    const mustTry = partnerPlayed || !partnerAfter || all; // going for every trick: don't leave it to partner
    if (fw.length) {
      if (after === 0) return fw[0];
      if (mustTry) {
        // Best chance: the card the fewest unseen cards can beat (lowest such card)
        const gone = new Set(G.played.map(x => x.id)); for (const x of hand) gone.add(x.id);
        const risk = c => G.fullDeck.filter(d => d.s === c.s && d.r >= c.r && d.id !== c.id && !gone.has(d.id)).length;
        const tw = winners.filter(c => c.s === T).sort((a, b) => a.r - b.r);
        const best = fw.slice().sort((a, b) => risk(a) - risk(b) || a.r - b.r)[0];
        if (risk(best) > 0 && tw.length && G.leadSuit !== T) return tw[0];
        return best;
      }
      // Players still to come: only commit a high card if nothing left out can beat it
      const safe = fw.filter(c => this.isBoss(seat, c));
      if (safe.length) return safe[0];
      const tw = winners.filter(c => c.s === T).sort((a, b) => a.r - b.r);
      if (tw.length && G.leadSuit !== T) return tw[0];
      return lowest(legal);
    }
    return winners.sort((a, b) => a.r - b.r)[0];
  }
  botLead(seat, hand, all = false) {
    const G = this.G, T = G.trump, team = seat % 2, bidTeam = G.bid.seat % 2 === team;
    const low = cs => cs.slice().sort((a, b) => a.r - b.r)[0];
    const of = s => hand.filter(c => c.s === s);
    const others = [...Array(G.n).keys()].filter(i => i !== seat);
    const partners = others.filter(i => i % 2 === team).sort((a, b) => (b === G.bid.seat) - (a === G.bid.seat));
    const opps = others.filter(i => i % 2 !== team);
    const sees = p => this.khulSees(seat, p); // Khul: hands we can see are known exactly
    const isVoid = (p, s) => { const h = sees(p); return h ? !h.some(c => c.s === s) : G.voids[p].has(s); };
    const mayTrump = p => { const h = sees(p); return h ? h.some(c => c.s === T) : !G.voids[p].has(T); };
    const oppCuts = s => opps.some(p => isVoid(p, s) && mayTrump(p));
    const r = G.returnTo[seat]; G.returnTo[seat] = null;
    if (this.khulAI(seat)) { const k = this.khulLead(seat, hand); if (k) return k; }
    if (all) {
      // Going for every trick: bidding team pulls out the opponents' trumps with a top trump, then leads cards nobody can beat
      const top = hand.filter(c => c.s === T).sort((a, b) => b.r - a.r)[0];
      const seen = new Set(G.played.map(x => x.id)); for (const x of G.players[seat].hand) seen.add(x.id);
      const oppTrumps = opps.some(mayTrump) && G.fullDeck.some(d => d.s === T && !seen.has(d.id));
      if (bidTeam && top && oppTrumps && this.isBoss(seat, top)) return top;
      const boss = hand.filter(c => !isJ(c) && c.s !== T && !oppCuts(c.s) && this.isBoss(seat, c)).sort((a, b) => b.r - a.r)[0];
      if (boss) return boss;
    }
    // A lead that sets up partner's cut should be a low card, not an Ace or King that could be wasted
    const cheap = s => { const c = of(s).length ? low(of(s)) : null; return c && (c.r < 13 || this.isBoss(seat, c)) ? c : null; };
    if (r && r.suit !== T && cheap(r.suit) && mayTrump(r.partner)) return cheap(r.suit);
    for (const p of partners) { if (!mayTrump(p)) continue; for (const s of (sees(p) ? SUITS.filter(x => isVoid(p, x)) : G.voids[p])) if (s !== T && cheap(s)) return cheap(s); }
    const trumps = of(T).sort((a, b) => b.r - a.r);
    const safe = hand.filter(c => c.s !== T && !isJ(c) && !oppCuts(c.s));
    const pool = safe.length ? safe : hand.filter(c => c.s !== T && !isJ(c));
    if (seat === G.bid.seat && trumps.length >= 2 && !all) {
      const single = SUITS.find(s => s !== T && of(s).length === 1 && of(s)[0].r < 14 && !oppCuts(s));
      if (single) return of(single)[0];
    }
    if (bidTeam && trumps.length >= 4 && this.isBoss(seat, trumps[0])) return trumps[0];
    // Lead a card nobody can beat in its suit (with two decks an Ace is only safe once the other Ace is gone)
    const boss = pool.filter(c => this.isBoss(seat, c)).sort((a, b) => b.r - a.r)[0]; if (boss) return boss;
    if (!pool.length) return trumps.length ? trumps[trumps.length - 1] : hand[0];
    // Don't lead an unprotected Ace or King that a higher or duplicate card can still take
    const modest = pool.filter(c => c.r < 13 || this.isBoss(seat, c));
    const groups = {}; for (const c of (modest.length ? modest : pool)) (groups[c.s] = groups[c.s] || []).push(c);
    const suits = Object.keys(groups).sort((a, b) => groups[b].length - groups[a].length);
    return low(groups[suits[0]]);
  }

  // Guided practice, first hand: deal the new player's team the strong cards so they get a confident first win.
  // The player gets the top trump-suit cards and aces (and a joker in their first 5 cards in Joker mode); partners get most of the other good cards.
  rigDeck() {
    const G = this.G, n = G.n, h = this.seats.findIndex((_, i) => this.isHuman(i)); if (h < 0) return;
    G.dealer = h; G.newbie = h; // the new player deals, so they bid last in every round
    const T = SUITS[Math.floor(Math.random() * 4)];
    const val = c => (isJ(c) ? 100 : (c.s === T ? 50 : 0) + c.r);
    const pool = shuffle(G.deck.slice()).sort((a, b) => val(b) - val(a));
    const take = c => pool.splice(pool.indexOf(c), 1)[0];
    const hands = Array.from({ length: n }, () => []);
    const mine = hands[h];
    const jok = pool.find(isJ); if (jok) mine.push(take(jok));
    pool.filter(c => c.s === T).slice(0, 4).forEach(c => mine.push(take(c)));
    pool.filter(c => c.s !== T && !isJ(c) && c.r === 14).slice(0, 2).forEach(c => mine.push(take(c)));
    const lows = shuffle(pool.filter(c => !isJ(c) && c.r <= 9 && c.s !== T)); while (mine.length < 13 && lows.length) mine.push(take(lows.pop()));
    // The rest: from strongest down, partners get about 3 of every 4 good cards
    const partners = [...Array(n).keys()].filter(i => i !== h && i % 2 === h % 2), opps = [...Array(n).keys()].filter(i => i % 2 !== h % 2);
    const room = side => side.filter(i => hands[i].length < 13);
    for (const c of pool.slice()) {
      const pr = room(partners), op = room(opps);
      const side = !op.length || (pr.length && (isJ(c) || Math.random() < 0.78)) ? pr : op; // a second joker (8 players) goes to a partner
      hands[side[Math.floor(Math.random() * side.length)]].push(take(c));
    }
    // Deal order: the player's first 5 cards hold their best trumps (and the joker), so they can bid in round 1
    mine.sort((a, b) => val(b) - val(a));
    const first = [...mine.slice(0, 4), mine[mine.length - 1]];
    const firstSet = new Set(first);
    hands[h] = [...first, ...shuffle(mine.filter(c => !firstSet.has(c)))];
    for (let i = 0; i < n; i++) if (i !== h) shuffle(hands[i]);
    // Rebuild the deck so deal() hands out exactly these cards (deal pops from the end, 5 then 4 then 4)
    const start = (G.dealer + 1) % n, popped = [], next = Array(n).fill(0);
    for (const k of [5, 4, 4]) for (let i = 0; i < k; i++) for (let j = 0; j < n; j++) { const st = (start + j) % n; popped.push(hands[st][next[st]++]); }
    if (popped.some(c => !c) || popped.length !== G.deck.length) return; // safety: keep the normal shuffle
    G.deck = popped.reverse(); G.rigged = true;
  }

  // ---------- flow ----------
  async deal(k) {
    const G = this.G, start = (G.dealer + 1) % G.n;
    const got = Array.from({ length: G.n }, () => []);
    for (let i = 0; i < k; i++) for (let j = 0; j < G.n; j++) { const c = G.deck.pop(); G.players[(start + j) % G.n].hand.push(c); got[(start + j) % G.n].push([c.id, c.s, c.r]); }
    this.rec({ t: 'd', c: got });
    this.broadcast(); this.fx('deal');
    await this.sleep(PACE.deal + (G.rigged ? k * 300 * SPEED : 0)); // first hand: the app deals your cards one by one
  }
  async biddingRound(r) {
    const G = this.G, start = (G.dealer + 1) % G.n, before = G.bid ? G.bid.value : 0, maxV = this.khul ? 13 : r === 1 ? 7 : 13;
    const minV = this.khul ? 8 : 6; // Khul: bidding opens at 8
    const raised = new Set(), out = new Set(); // who bid in this round, and who then dropped out
    const watcher = G.rigged && r < 3 ? G.newbie : -1; // first coached hand: the new player watches rounds 1 and 2, then bids in round 3
    const turn = async seat => {
      if (seat === watcher) { G.hist.push({ r, seat, v: null, watch: true }); this.rec({ t: 'b', r, s: seat, v: null, w: 1 }); G.acts[seat] = 'Watch'; this.broadcast(); return seat; }
      G.main = `Waiting for {n${seat}} to bid`;
      const cur = G.bid ? G.bid.value : 5;
      const forced = this.khul && !G.bid; // Khul: the first bidder can't pass
      // The current holder may raise their own bid too (for example to change trump)
      const options = []; for (let v = Math.max(minV, cur + 1); v <= maxV; v++) options.push(v);
      const v = await this.ask(seat, 'bid', { kind: 'bid', round: r, options, ...(this.khul ? { khul: true, noPass: forced } : {}) },
        () => (this.khul ? this.khulBotBid(seat, options, forced) : this.kakaBid(seat, r, options)),
        val => options.includes(val) || (!forced && (val === 0 || val === null)));
      const val = v || null;
      G.hist.push({ r, seat, v: val }); this.rec({ t: 'b', r, s: seat, v: val });
      if (val) {
        const support = G.supportSeat === seat && !this.isHuman(seat);
        const own = !!(G.bid && G.bid.seat === seat);
        G.bid = { value: val, seat }; G.acts[seat] = val; raised.add(seat);
        this.log(support ? `{n${seat}} raises to ${val} to back partner's ${SNAME[G.trump]}` : own ? `{v${seat}:raise:raises} own bid to ${val}` : `{v${seat}:bid:bids} ${val}`);
        this.fx(support ? 'support' : 'bid', { seat, v: val });
      } else {
        G.acts[seat] = 'Pass'; this.log(`{v${seat}:pass:passes}`); this.fx('pass', { seat });
        if (raised.has(seat)) out.add(seat);
      }
      if (G.supportSeat === seat && !val) G.supportSeat = -1;
      this.broadcast();
      return seat;
    };
    let last = start - 1;
    for (let k = 0; k < G.n; k++) last = await turn((start + k) % G.n);
    // Anyone who bid this round and was then outbid (by an opponent or a partner) gets another chance, round and round, until nobody raises
    for (let guard = 0; guard < 60; guard++) {
      let asked = false;
      for (let k = 1; k <= G.n; k++) {
        const seat = (last + k) % G.n;
        if (!raised.has(seat) || out.has(seat) || !G.bid || G.bid.seat === seat || G.bid.value >= maxV) continue;
        if (G.bid.seat % 2 === seat % 2 && !this.isHuman(seat)) { out.add(seat); continue; } // a bot doesn't raise over its own partner
        last = await turn(seat); asked = true; break;
      }
      if (!asked) break;
    }
    G.active = -1;
    if (!G.bid) {
      G.bid = { value: minV, seat: start }; G.acts[start] = minV; G.hist.push({ r, seat: start, v: minV, forced: true }); this.rec({ t: 'b', r, s: start, v: minV, f: 1 });
      this.log(`All passed. {v${start}:are:is} forced to bid ${minV}`); this.broadcast();
      await this.sleep(PACE.bot);
    }
    return G.bid.value !== before;
  }
  async callTrump() {
    const G = this.G, seat = G.bid.seat;
    G.main = `Waiting for {n${seat}} to call trump`;
    const s = await this.ask(seat, 'trump', { kind: 'trump', bid: G.bid.value, current: G.trump }, () => this.kakaTrump(seat), v => SUITS.includes(v));
    const prev = G.trump; G.trump = s;
    const kind = !prev ? 'call' : prev !== s ? 'change' : 'keep';
    this.rec({ t: 't', s: seat, x: s, k: kind });
    this.log(kind === 'call' ? `{v${seat}:call:calls} ${SNAME[s]} trump` : kind === 'change' ? `{v${seat}:change:changes} trump to ${SNAME[s]}` : `Trump stays ${SNAME[s]}`);
    G.active = -1; this.broadcast();
    this.fx('trump', { s, sub: kind === 'call' ? `Called by {n${seat}}` : kind === 'change' ? `Changed by {n${seat}}` : `Kept by {n${seat}}`, seat });
    await this.sleep(PACE.trump);
  }
  playCard(seat, card) {
    const G = this.G, h = G.players[seat].hand; h.splice(h.findIndex(c => c.id === card.id), 1);
    if (!G.trick.length) G.leadSuit = card.s;
    G.trick.push({ seat, card }); G.played.push(card);
    this.rec({ t: 'p', s: seat, c: card.id });
    if (G.trick.length > 1 && card.s !== G.leadSuit) G.voids[seat].add(G.leadSuit);
    if (isJ(card)) {
      const second = this.jokerCount() === 2;
      this.log(`{v${seat}:throw:throws} a Joker${second ? ' (cancels the first)' : ''}`);
      this.broadcast(); this.fx('joker', { seat, second }); return;
    }
    const cut = G.trick.length > 1 && card.s === G.trump && G.leadSuit !== G.trump;
    const over = cut && G.trick.slice(0, -1).some(t => t.card.s === G.trump);
    this.log(`{v${seat}:play:plays} ${RL(card.r)}${SYM[card.s]}${cut ? (over ? ' (over cut)' : ' (cut)') : ''}`);
    this.broadcast(); this.fx('card', { seat, cut, over, s: card.s });
  }
  async playTricks() {
    const G = this.G; let leader = G.bid.seat; const bt = G.bid.seat % 2, v = this.need();
    for (let t = 0; t < 13; t++) {
      G.trick = []; G.leadSuit = null;
      if (await this.gameDecidedCheck()) return 'decided'; // last hand: the losing team can't catch up any more
      const lh = G.players[leader].hand;
      if (lh.length && lh.every(isJ)) {
        const ot = 1 - leader % 2, left = lh.length;
        G.tricksWon[ot] += left; G.stuckJ = left; // stuck jokers are gone too: their lights go off
        this.log(`{v${leader}:are:is} stuck with ${left === 1 ? 'a joker' : left + ' jokers'}`);
        G.main = `{n${leader}} can't lead a joker. {t${ot}} take ${left} trick${left > 1 ? 's' : ''}`;
        this.rec({ t: 'x', s: leader, left, team: ot });
        this.broadcast(); this.fx('stuck', { seat: leader, left, team: ot });
        await this.sleep(2200 * SPEED);
        break;
      }
      // Declare victory: the leader's own cards win every trick still needed. Bots (and players away) declare by themselves.
      let offer = this.declareOffer(leader), declared = false;
      if (offer && !this.isHuman(offer.by)) { await this.sleep(PACE.bot); declared = await this.declareRun(offer); offer = null; }
      if (declared) break;
      for (let k = 0; k < G.n; k++) {
        const seat = (leader + k) % G.n;
        G.main = `Waiting for {n${seat}} to play`;
        const legal = this.legalCards(G.players[seat].hand);
        const ids = legal.map(c => c.id);
        const off = k === 0 ? offer : null;
        let cardId = await this.ask(seat, 'play', { kind: 'play', legal: ids, ...(off ? { declare: { k: off.k, kind: off.kind, cards: off.win.map(c => c.id) } } : {}) },
          () => this.kakaPlay(seat).id, id => ids.includes(id) || (!!off && id === -1));
        if (cardId === -1) { // tapped Declare
          if (await this.declareRun(off)) { declared = true; break; }
          G.main = `Waiting for {n${seat}} to play`;
          cardId = await this.ask(seat, 'play', { kind: 'play', legal: ids }, () => this.kakaPlay(seat).id, id => ids.includes(id));
        }
        this.playCard(seat, G.players[seat].hand.find(c => c.id === cardId));
      }
      if (declared) break;
      G.active = -1;
      const res = this.trickResult();
      const L = G.trick[0].seat;
      if (!res.flipped && !res.second && L !== res.lead && L % 2 === res.lead % 2) G.returnTo[res.lead] = { suit: G.trick[0].card.s, partner: L };
      G.tricksWon[res.team]++; G.players[res.credit].tricks++;
      this.rec({ t: 'w', team: res.team, cr: res.credit, ld: res.lead, fl: res.flipped ? 1 : 0, sec: res.second ? 1 : 0, sh: res.show.card.id });
      if (res.second) { this.log(`Jokers cancel. {v${res.credit}:win:wins} the trick`); G.main = `Jokers cancel. {v${res.credit}:win:wins} the trick, {v${res.lead}:lead:leads} next`; }
      else if (res.flipped) { this.log(`Joker flips the trick to {tl${res.team}}`); G.main = `Joker reverses it. {t${res.team}} take the trick, {v${res.lead}:lead:leads} next`; }
      else G.main = `{v${res.lead}:win:wins} the trick`;
      this.broadcast();
      this.talkTrick(res);
      this.fx('trick', { team: res.team, credit: res.credit, lead: res.lead, flipped: res.flipped, showSeat: res.show.seat, showId: res.show.card.id });
      await this.sleep(PACE.trick + (res.flipped ? 500 : 0));
      // Remember the finished trick, so a phone that froze for a moment can still show it before it is cleared
      this.trickNo = (this.trickNo || 0) + 1;
      G.lastTrick = { k: this.trickNo, trick: G.trick.slice(), credit: res.credit, team: res.team, show: { seat: res.show.seat, id: res.show.card.id } };
      G.trick = []; G.leadSuit = null; this.broadcast();
      await this.sleep(350 * SPEED);
      leader = res.lead;
      if (this.khul ? await this.khulDone() : G.tricksWon[bt] >= v || G.tricksWon[1 - bt] > 13 - v) break;
    }
  }
  nextDealer() {
    const G = this.G, last = G.bid.seat;
    if (G.score === 0) { G.dealer = (G.dealer + 1) % G.n; return; }
    const behind = G.score > 0 ? 1 : 0;
    G.dealer = last % 2 === behind ? last : (last - 1 + G.n) % G.n;
  }
  async endHand() {
    const G = this.G, bt = G.bid.seat % 2, ot = 1 - bt, v = G.bid.value, tw = G.tricksWon, req = this.need();
    let winner, pts, title, kind, all13 = false;
    // Khul (manager, Dec 14 2026): made = bid, sweep = 2x (kept even if a trick is lost while going for 13), all 13 tricks = 52, broken = 2x to the other team (no 4x whitewash)
    if (this.khul) {
      const sweep = G.lock === 'sweep' || (G.lock == null && tw[ot] === 0);
      if (tw[bt] >= req) { winner = bt; all13 = tw[bt] === 13; pts = all13 ? 52 : sweep ? 2 * v : v; kind = sweep ? 'sweep' : 'made'; title = all13 ? `All 13 tricks! {t${bt}} score 52` : sweep ? `Clean sweep. {t${bt}} score double` : `{t${bt}} made the bid`; }
      else { winner = ot; pts = 2 * v; kind = 'broken'; title = `Bid broken. {t${ot}} score double`; }
    } else if (tw[bt] >= req) { winner = bt; if (tw[ot] === 0) { pts = 2 * v; kind = 'sweep'; title = `Clean sweep. {t${bt}} score double`; } else { pts = v; kind = 'made'; title = `{t${bt}} made the bid`; } }
    else { winner = ot; if (tw[bt] === 0) { pts = 4 * v; kind = 'whitewash'; title = `Whitewash. {t${ot}} score 4×`; } else { pts = 2 * v; kind = 'broken'; title = `Bid broken. {t${ot}} score double`; } }
    G.score += winner === 0 ? pts : -pts; G.won[winner] += pts;
    // Game ends at a 52 point lead, or when the hand limit is reached and one team is ahead (level score: play a decider hand)
    const limitHit = this.limit && G.handNo >= this.limit;
    const over = Math.abs(G.score) >= TARGET || (limitHit && G.score !== 0);
    if (!over) this.nextDealer();
    G.phase = 'done'; G.main = title;
    G.result = { title, winner, pts, kind, all13, declared: G.declared || null, contract: `${v} ${SYM[G.trump]}`, bidSeat: G.bid.seat, tricks: tw.slice(), next: over ? null : G.dealer, over,
      byLimit: over && Math.abs(G.score) < TARGET, deciderNext: !over && limitHit, endsAt: over ? 0 : Date.now() + HAND_END_MS, handNo: G.handNo };
    if (over) G.over = { winner: G.score > 0 ? 0 : 1 };
    if (G.rec) {
      G.rec.res = { title, winner, pts, kind, all13, v, trump: G.trump, bidSeat: G.bid.seat, tricks: tw.slice(), score: G.score, over };
      G.result.replay = this.onReplay ? this.onReplay(G.rec) : null;
      if (G.result.replay) (this.replays = this.replays || []).push({ h: G.handNo, id: G.result.replay, kind, contract: G.result.contract, bidder: this.seats[G.bid.seat].name, winner });
    }
    if (over) this.phase = 'over';
    // Progress hook (XP and coins for signed-in players)
    if (this.onHandEnd) {
      const seats = this.seats.map((st, i) => ({ seat: i, pid: !st.bot && st.pid ? st.pid : null, team: i % 2 }));
      try { this.onHandEnd({ seats, winner, kind, bidSeat: G.bid.seat, over, gameWinner: over ? (G.score > 0 ? 0 : 1) : null, n: this.n }); } catch (e) { console.error('progress', e); }
    }
    this.talkHand(winner, kind, over);
    this.broadcast(); this.fx('handEnd', { team: winner, kind, over, gameWinner: over ? (G.score > 0 ? 0 : 1) : null });
    if (over) return true;
    await new Promise(res => { const t = setTimeout(res, HAND_END_MS); this.waitNext = () => { clearTimeout(t); res(); }; });
    this.waitNext = null;
    await this.coachWait();
    if (!this.alive) throw new Abort();
    if (winner !== bt) this.swapFailedBidder(G.bid.seat);
    this.checkAwaySwap();
    G.result = null; G.handNo++;
    return false;
  }
  setLimit(pid, lim) {
    if (pid !== this.hostId) return 'Only the host can change this';
    if (this.phase !== 'lobby') return 'You can change game length before the game starts';
    if (![0, 6, 10].includes(lim)) return 'Not allowed';
    this.limit = lim; this.broadcast(); return null;
  }
  dealNow(pid) { if (pid === this.hostId && this.waitNext) this.waitNext(); }
  playAgain(pid) {
    if (pid !== this.hostId || this.phase !== 'over' || this.running) return 'Only the host can restart';
    this.coachGames = (this.coachGames || 0) + 1; this.newGame(); return null;
  }
  // ---------- Khul (Rahim Yar Khan variant; testers' beta, Dec 2026) ----------
  // All 13 cards first, one bidding round that opens at 8 (the first bidder can't pass), trump,
  // then the bid winner's partner lays their cards open and the bid winner plays them.
  async khulDealBid() {
    const G = this.G;
    G.round = 1; G.phase = 'deal'; G.main = 'Dealing 13 cards each';
    await this.deal(13);
    G.phase = 'bid'; G.acts = {};
    await this.biddingRound(1);
    this.khulTalkBid();
    await this.callTrump();
    G.roundTrump[1] = { s: G.trump, seat: G.bid.seat, v: G.bid.value };
    G.dummy = (G.bid.seat + 2) % G.n;
    this.rec({ t: 'o', s: G.dummy });
    this.log(`{v${G.dummy}:open:opens} the cards. {v${G.bid.seat}:play:plays} them`);
    G.main = `{n${G.dummy}} opens the cards`;
    this.broadcast(); this.fx('open', { seat: G.dummy, sub: `{v${G.bid.seat}:play:plays} them` });
    this.khulTalkOpen();
    await this.sleep(PACE.trump);
  }
  // Bots: opener bids 8; others raise by one while their cards (plus a little for seeing the partner's hand) are worth more
  khulBotBid(seat, options, forced) {
    const G = this.G, p = G.players[seat], h = p.hand.length, per = 13 / G.n;
    if (forced) return options[0];
    if (G.bid && G.bid.seat % 2 === seat % 2) return null; // never over my partner
    const share = Math.max(...SUITS.map(s => power(p.hand, s))) / G.avg[h];
    const jk = p.hand.filter(isJ).length;
    const est = per * share + per * 0.95 + 0.4 + jk * (0.3 + 0.5 * Math.max(0, Math.min(1, share - 1))) + (Math.random() - 0.5) * 0.4;
    const cur = G.bid ? G.bid.value : 7;
    return Math.floor(est) > cur && options.includes(cur + 1) ? cur + 1 : null;
  }
  // Khul: is the hand over? Made or broken ends it. After a sweep (bid made, no trick lost) the bid winner chooses:
  // go on for all 13 (52 points; losing a trick still keeps the 2x sweep) or end the hand with the 2x.
  async khulDone() {
    const G = this.G, bt = G.bid.seat % 2, ot = 1 - bt, v = this.need(), tw = G.tricksWon;
    if (tw[bt] >= v) {
      if (G.lock == null) G.lock = tw[ot] === 0 ? 'sweep' : 'made';
      if (G.lock !== 'sweep' || tw[ot] > 0 || tw[bt] >= 13) return true;
      if (G.go == null) {
        const seat = G.bid.seat;
        const go = await this.ask(seat, 'go', { kind: 'go', bid: G.bid.value, pts: 2 * G.bid.value, left: 13 - tw[bt] },
          () => 1, val => val === 0 || val === 1); // bots (and a timed-out turn) go on: a lost trick still keeps the 2x
        G.go = !!go; this.rec({ t: 'g', s: seat, v: G.go ? 1 : 0 }); this.khulTalkGo(G.go);
        this.log(G.go ? `{v${seat}:go:goes} for all 13` : `{v${seat}:end:ends} the hand with a clean sweep`);
        if (G.go) { G.main = `{n${seat}} goes for all 13`; this.broadcast(); this.fx('go', { seat }); await this.sleep(PACE.trump); }
      }
      return !G.go;
    }
    if (tw[ot] > 13 - v) { if (G.lock == null) G.lock = 'broken'; return true; }
    return false;
  }
  async playHand() {
    const G = this.G;
    Object.assign(G, {
      voids: Array.from({ length: G.n }, () => new Set()), returnTo: Array(G.n).fill(null), hist: [], roundTrump: {}, supportSeat: -1, played: [], stuckJ: 0,
      bid: null, trump: null, acts: {}, trick: [], leadSuit: null, tricksWon: [0, 0], round: 0, phase: 'deal', active: -1, log: [], result: null,
      dummy: null, lock: null, go: null, // Khul: open hand seat, the locked sweep, and the bid winner's choice to go for all 13
      decl: null, declared: null, declNo: null, gd: null, gdAsked: false, // Declare victory / Game decided
    });
    G.players.forEach(p => { p.hand = []; p.tricks = 0; });
    G.deck = shuffle(buildDeck(G.n, G.joker));
    G.rigged = false; G.newbie = -1;
    G.rec = { v: 1, at: Date.now(), n: G.n, joker: G.joker, khul: this.khul || undefined, handNo: G.handNo, limit: this.limit, dealer: G.dealer, score: G.score,
      seats: this.seats.map(st => ({ name: st.name, bot: !!st.bot, av: !st.bot && st.pid && this.avOf ? this.avOf(st.pid) : st.bot ? this.botAv(st.name) : null })), ev: [] };
    if (this.guidedOn() && G.handNo === 1 && !this.coachGames) this.rigDeck(); // winning first hand, first game only
    this.log(`{v${G.dealer}:deal:deals}`);
    const plan = [5, 4, 4];
    if (this.khul) await this.khulDealBid();
    else for (let r = 1; r <= 3; r++) {
      G.round = r; G.phase = 'deal'; G.main = `Round ${r}: dealing ${plan[r - 1]} cards each`;
      await this.deal(plan[r - 1]);
      G.phase = 'bid'; G.acts = {};
      const raised = await this.biddingRound(r);
      if (raised && r > 1) this.talkBid();
      if (raised || !G.trump) await this.callTrump();
      else { this.rec({ t: 't', s: G.bid.seat, x: G.trump, k: 'stay' }); this.log(`No raise. Trump stays ${SNAME[G.trump]}`); this.broadcast(); this.fx('trump', { s: G.trump, sub: 'No raise. Trump stays' }); await this.sleep(PACE.trump); }
      G.roundTrump[r] = { s: G.trump, seat: G.bid.seat, v: G.bid.value };
    }
    G.phase = 'play'; G.acts = {};
    G.main = `{v${G.bid.seat}:lead:leads}`; this.broadcast();
    await this.sleep(500 * SPEED);
    if (await this.playTricks() === 'decided') return this.endDecided();
    return this.endHand();
  }
}

module.exports = { Table, buildDeck, isJ };
