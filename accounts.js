// Player accounts: Google sign-in through Supabase, profiles, XP levels, coins and the table theme store.
// Needs SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_KEY on the server.
// For local testing only, DEV_LOGIN=1 enables a fake sign-in and keeps profiles in memory.

// Keep only https://xxxx.supabase.co even if a longer address (like .../rest/v1/) was pasted
const SB_URL = (() => { const raw = (process.env.SUPABASE_URL || '').trim(); if (!raw) return ''; try { return new URL(raw.includes('://') ? raw : 'https://' + raw).origin; } catch (e) { return raw.replace(/\/+$/, ''); } })();
const ANON = (process.env.SUPABASE_ANON_KEY || '').trim();
const SERVICE = (process.env.SUPABASE_SERVICE_KEY || '').trim();
const DEV = process.env.DEV_LOGIN === '1';
const enabled = !!(SB_URL && ANON && SERVICE);

// ---- rules ----
const XP = { hand: 10, handWin: 10, bidMade: 10, sweep: 20, whitewash: 20, game: 20, gameWin: 50 };
const COINS = { game: 5, gameWin: 20, daily: 25, levelUp: 50 };
const STORE = {
  green: { name: 'Classic green', price: 0 },
  royal: { name: 'Royal blue', price: 150 },
  maroon: { name: 'Maroon velvet', price: 150 },
  midnight: { name: 'Midnight', price: 300 },
  gold: { name: 'Gold room', price: 500, level: 5 },
};
// Total XP needed to reach a level: L1 = 0, L2 = 100, L3 = 300, L4 = 600 ...
const xpForLevel = L => 50 * L * (L - 1);
function levelOf(xp) { let L = 1; while (xpForLevel(L + 1) <= xp) L++; return L; }

const cache = new Map(); // uid -> profile
const tokenCache = new Map(); // token -> {user, at}

async function sb(path, opts = {}) {
  const r = await fetch(SB_URL + path, {
    ...opts,
    // New-style secret keys (sb_secret_...) go only in the apikey header; legacy service_role keys also go in Authorization
    headers: { apikey: SERVICE, ...(SERVICE.startsWith('sb_') ? {} : { Authorization: 'Bearer ' + SERVICE }), 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  if (!r.ok) throw new Error('Supabase ' + r.status + ' ' + (await r.text()).slice(0, 200));
  const t = await r.text(); return t ? JSON.parse(t) : null;
}

async function verify(token) {
  if (!enabled || !token) return null;
  const c = tokenCache.get(token);
  if (c && Date.now() - c.at < 10 * 60 * 1000) return c.user;
  const r = await fetch(SB_URL + '/auth/v1/user', { headers: { apikey: ANON, Authorization: 'Bearer ' + token } });
  if (!r.ok) return null;
  const u = await r.json();
  const md = u.user_metadata || {};
  const user = { id: u.id, name: String(md.full_name || md.name || (u.email || 'Player').split('@')[0]).slice(0, 14), avatar: md.avatar_url || md.picture || '' };
  tokenCache.set(token, { user, at: Date.now() });
  if (tokenCache.size > 5000) tokenCache.clear();
  return user;
}

function blank(user) {
  return { id: user.id, name: user.name, avatar: user.avatar || '', xp: 0, coins: 50, games: 0, wins: 0, hands: 0, hand_wins: 0,
    bids_made: 0, bids_total: 0, sweeps: 0, last_daily: null, owned: ['green'], equipped: { felt: 'green' } };
}
async function load(user) {
  if (cache.has(user.id)) return cache.get(user.id);
  let p = null;
  if (enabled) {
    const rows = await sb(`/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=*`);
    p = rows && rows[0];
    if (!p) {
      const created = await sb('/rest/v1/profiles', { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(blank(user)) });
      p = created[0];
    }
  } else p = blank(user);
  if (!Array.isArray(p.owned)) p.owned = ['green'];
  if (!p.equipped || typeof p.equipped !== 'object') p.equipped = { felt: 'green' };
  if (user.avatar && p.avatar !== user.avatar) p.avatar = user.avatar;
  cache.set(user.id, p);
  return p;
}
// Guests (not signed in) get the same kind of profile, keyed by the phone's player id, in guest_profiles (supabase-guests.sql)
const tableOf = p => (p._guest ? 'guest_profiles' : 'profiles');
async function loadGuest(pid, name, create = true) {
  const key = 'g:' + pid;
  if (cache.has(key)) return cache.get(key);
  const fresh = { id: pid, name: String(name || 'Guest').slice(0, 14), avatar: '', xp: 0, coins: 50, games: 0, wins: 0, hands: 0, hand_wins: 0,
    bids_made: 0, bids_total: 0, sweeps: 0, last_daily: null, owned: ['green'], equipped: { felt: 'green' } };
  let p = null;
  if (enabled) {
    const rows = await sb(`/rest/v1/guest_profiles?id=eq.${encodeURIComponent(pid)}&select=*`);
    p = rows && rows[0];
    if (!p && !create) return null;
    if (!p) p = { ...fresh, _unsaved: true }; // saved on the first change (e.g. after a hand), so visitors who never play leave no row
  } else { if (!create) return null; p = fresh; }
  if (!Array.isArray(p.owned)) p.owned = ['green'];
  if (!p.equipped || typeof p.equipped !== 'object') p.equipped = { felt: 'green' };
  p._guest = true;
  cache.set(key, p);
  return p;
}
// Signing in: everything the guest earned moves into the account, then the guest profile is removed
function mergeGuest(acct, g) {
  if (!g) return null;
  const stats = {}; for (const k of ['games', 'wins', 'hands', 'hand_wins', 'bids_made', 'bids_total', 'sweeps']) if (g[k]) stats[k] = g[k];
  acct.owned = [...new Set([...(acct.owned || []), ...(g.owned || [])])];
  const gs = g.equipped && g.equipped.skill;
  if (gs != null && gs > skillOf(acct)) acct.equipped = { ...(acct.equipped || {}), skill: gs };
  if (!acct.pic && g.pic) acct.pic = g.pic;
  const gain = award(acct, g.xp || 0, Math.max(0, (g.coins || 0) - 50), stats); // the 50 starting coins are not counted twice
  cache.delete('g:' + g.id); clearTimeout(saveTimers.get(g.id)); saveTimers.delete(g.id);
  if (enabled) sb(`/rest/v1/guest_profiles?id=eq.${encodeURIComponent(g.id)}`, { method: 'DELETE' }).catch(() => {});
  if (acct.pic && enabled) sb(`/rest/v1/profiles?id=eq.${encodeURIComponent(acct.id)}`, { method: 'PATCH', body: JSON.stringify({ pic: acct.pic }) }).catch(() => {});
  return gain;
}
const saveTimers = new Map();
function save(p) {
  if (!enabled) return;
  clearTimeout(saveTimers.get(p.id));
  saveTimers.set(p.id, setTimeout(() => {
    saveTimers.delete(p.id);
    const { id, pic, _guest, _unsaved, ...fields } = p; // the picture is saved on its own (see setPic)
    if (_unsaved) { // a new guest's first save: create the row
      delete p._unsaved;
      sb('/rest/v1/guest_profiles?on_conflict=id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ id, pic: pic || null, ...fields }) }).catch(e => console.error('save guest', e.message));
      return;
    }
    sb(`/rest/v1/${tableOf(p)}?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(fields) }).catch(e => console.error('save profile', e.message));
  }, 800));
}

// Profile picture: 'a:<n>' for a character (public/avatars/<n>.svg), 'e:<n>' for a ready-made avatar, a small JPEG (data URL) for an uploaded photo, '' for the Google photo
const AVATARS = ['🦁', '🐯', '🦊', '🐼', '🐨', '🐸', '🦉', '🐺', '🐻', '🦄', '🐵', '🐲', '🦅', '🐬', '🐝', '🌹'];
const CHARS = 12;
const picVer = s => { let h = 0; for (let i = 0; i < s.length; i += 7) h = (h * 31 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
function avOf(p) {
  if (!p) return null;
  const pic = p.pic || '';
  if (/^a:\d+$/.test(pic) && +pic.slice(2) < CHARS) return { a: +pic.slice(2) };
  if (/^e:\d+$/.test(pic) && AVATARS[+pic.slice(2)]) return { e: AVATARS[+pic.slice(2)] };
  if (pic.startsWith('data:image/')) return { u: `/pic/${p.id}?v=${picVer(pic)}` };
  return p.avatar ? { u: p.avatar } : null;
}
async function setPic(p, val) {
  val = String(val || '');
  if (!(val === '' || /^a:\d+$/.test(val) && +val.slice(2) < CHARS || /^e:\d+$/.test(val) && AVATARS[+val.slice(2)] || /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(val) && val.length <= 60000)) return 'That picture is not allowed';
  p.pic = val;
  if (enabled) {
    if (p._unsaved) { save(p); return null; }
    try { await sb(`/rest/v1/${tableOf(p)}?id=eq.${encodeURIComponent(p.id)}`, { method: 'PATCH', body: JSON.stringify({ pic: val }) }); }
    catch (e) { console.error('save picture', e.message); return 'Could not save the picture. Try again later.'; }
  }
  return null;
}
async function picData(id) {
  let pic = cache.has(id) ? cache.get(id).pic : cache.has('g:' + id) ? cache.get('g:' + id).pic : null;
  if (pic == null && enabled && /^[0-9a-f-]{36}$/.test(id)) {
    try { const r = await sb(`/rest/v1/profiles?id=eq.${id}&select=pic`); pic = r && r[0] ? r[0].pic : null; } catch (e) { pic = null; }
  }
  if (pic == null && enabled && /^p[a-z0-9]{8,30}$/.test(id)) { // a guest's uploaded photo
    try { const r = await sb(`/rest/v1/guest_profiles?id=eq.${id}&select=pic`); pic = r && r[0] ? r[0].pic : null; } catch (e) { pic = null; }
  }
  return pic && String(pic).startsWith('data:image/') ? pic : null;
}

// Delete an account for good: the Supabase user (profile and friends go with it), and the account link in daily stats
async function deleteAccount(id) {
  clearTimeout(saveTimers.get(id)); saveTimers.delete(id);
  cache.delete(id);
  for (const [k, v] of tokenCache) if (v.user.id === id) tokenCache.delete(k);
  if (!enabled) return null;
  if (!/^[0-9a-f-]{36}$/.test(id)) return 'Could not delete this account';
  try { await sb(`/auth/v1/admin/users/${id}`, { method: 'DELETE' }); }
  catch (e) { console.error('delete account', e.message); return 'Could not delete your account. Please try again later.'; }
  for (const t of ['profiles', 'friends']) await sb(`/rest/v1/${t}?${t === 'friends' ? `or=(a.eq.${id},b.eq.${id})` : `id=eq.${id}`}`, { method: 'DELETE' }).catch(() => {});
  for (const t of ['player_days', 'app_days']) await sb(`/rest/v1/${t}?uid=eq.${id}`, { method: 'PATCH', body: JSON.stringify({ uid: null }) }).catch(() => {});
  return null;
}

// Leaderboard of signed-in players (top 50), refreshed at most once a minute
const lbCache = {};
async function leaderboard(sort, me) {
  sort = sort === 'wins' ? 'wins' : 'xp';
  const order = sort === 'wins' ? 'wins.desc,games.asc,xp.desc' : 'xp.desc,wins.desc';
  let rows;
  const c = lbCache[sort];
  if (c && Date.now() - c.at < 60 * 1000) rows = c.rows;
  else {
    if (enabled) {
      try { rows = await sb(`/rest/v1/leaderboard?select=id,name,avatar,pic,xp,games,wins&games=gt.0&order=${order}&limit=50`); }
      catch (e) { rows = await sb(`/rest/v1/profiles?select=id,name,avatar,xp,games,wins&games=gt.0&order=${order}&limit=50`); } // view not created yet
    } else {
      rows = [...cache.values()].filter(p => p.games > 0).map(p => ({ ...p, pic: String(p.pic || '').startsWith('data:') ? 'u' : p.pic }))
        .sort((a, b) => sort === 'wins' ? (b.wins - a.wins) || (a.games - b.games) || (b.xp - a.xp) : (b.xp - a.xp) || (b.wins - a.wins)).slice(0, 50);
    }
    lbCache[sort] = { rows, at: Date.now() };
  }
  const shape = (r, rank) => ({ rank, name: r.name, level: levelOf(r.xp || 0), xp: r.xp || 0, wins: r.wins || 0, games: r.games || 0, me: !!(me && r.id === me.id),
    av: r.pic === 'u' ? { u: `/pic/${r.id}` } : avOf({ ...r, pic: r.pic || '' }) });
  const list = rows.map((r, i) => shape(r, i + 1));
  let mine = null;
  if (me && me.games > 0 && !list.some(r => r.me)) {
    let ahead = 0;
    const v = sort === 'wins' ? me.wins : me.xp;
    if (enabled) {
      try { const r = await fetch(SB_URL + `/rest/v1/profiles?select=id&${sort}=gt.${Number(v) || 0}&limit=1`, { headers: { apikey: SERVICE, ...(SERVICE.startsWith('sb_') ? {} : { Authorization: 'Bearer ' + SERVICE }), Prefer: 'count=exact' } });
        ahead = Number((r.headers.get('content-range') || '/0').split('/')[1]) || 0; } catch (e) { ahead = 0; }
    } else ahead = [...cache.values()].filter(p => (sort === 'wins' ? p.wins : p.xp) > v).length;
    mine = shape({ ...me, pic: String(me.pic || '').startsWith('data:') ? 'u' : me.pic }, ahead + 1);
  }
  return { sort, list, mine };
}

// Light profile info (name, picture, level) for a list of players, e.g. a friends list
async function people(ids) {
  ids = [...new Set(ids)].filter(id => /^[0-9a-zA-Z_-]{1,64}$/.test(id));
  const out = new Map(), missing = [];
  for (const id of ids) { const p = cache.get(id); if (p) out.set(id, { ...p, pic: String(p.pic || '').startsWith('data:') ? 'u' : p.pic }); else missing.push(id); }
  if (enabled && missing.length) {
    const list = missing.map(encodeURIComponent).join(',');
    let rows;
    try { rows = await sb(`/rest/v1/leaderboard?select=id,name,avatar,pic,xp&id=in.(${list})`); }
    catch (e) { rows = await sb(`/rest/v1/profiles?select=id,name,avatar,xp&id=in.(${list})`); }
    for (const r of rows || []) out.set(r.id, r);
  }
  return ids.filter(id => out.has(id)).map(id => { const r = out.get(id); return { id, name: r.name, level: levelOf(r.xp || 0), av: r.pic === 'u' ? { u: `/pic/${id}` } : avOf({ ...r, pic: r.pic || '' }) }; });
}

function today() { return new Date().toISOString().slice(0, 10); }
function claimDaily(p) {
  if (p.last_daily === today()) return 0;
  p.last_daily = today(); p.coins += COINS.daily; save(p); return COINS.daily;
}

// Apply gains; returns what changed so the player can see it
function award(p, xp, coins, stats = {}) {
  const before = levelOf(p.xp);
  p.xp += xp; p.coins += coins;
  for (const [k, v] of Object.entries(stats)) p[k] = (p[k] || 0) + v;
  const after = levelOf(p.xp);
  let bonus = 0;
  if (after > before) { bonus = COINS.levelUp * (after - before); p.coins += bonus; }
  save(p);
  return { xp, coins: coins + bonus, levelUp: after > before ? after : 0 };
}

// Skill stage: 0 beginner (Classic with bots), 1 Classic done (won a game with the tutorial off), 2 Joker done too.
// Stored in equipped.skill (no new column). Accounts from before this rule with 5+ games count as 2.
function skillOf(p) {
  if (!p) return 0;
  const k = p.equipped && p.equipped.skill;
  return k != null ? k : ((p.games || 0) >= 5 ? 2 : (p.hands || 0) >= 5 ? 1 : 0); // 5 hands played (Nov 26 2026)
}
function setSkill(p, k) { if (k <= skillOf(p)) return false; p.equipped = { ...(p.equipped || {}), skill: k }; if (!p._unsaved) save(p); return true; } // a new guest is saved only once they play
// Closed testers: Google accounts made before Play production (Nov 14 2026), plus accounts the manager adds below.
// They get beta features first (Khul), Kaka and bot table talk.
const EXTRA_TESTERS = new Set([
  '02982fac-b09c-4fcd-a6c8-3d4cc8b35a6a', // Abdul Rehman (Rahim Yar Khan, suggested Khul), added Dec 13 2026
]);
function isTester(p) { return !!(p && !p._guest && ((p.created_at && p.created_at < '2026-11-14') || EXTRA_TESTERS.has(String(p.id)))); }
function view(p) {
  if (!p) return null;
  const L = levelOf(p.xp), base = xpForLevel(L), next = xpForLevel(L + 1);
  return {
    name: p.name, avatar: p.avatar, av: avOf(p), pic: p.pic && !p.pic.startsWith('data:') ? p.pic : (p.pic ? 'u' : ''), level: L, xp: p.xp, levelXp: p.xp - base, levelNeed: next - base, coins: p.coins,
    games: p.games, wins: p.wins, hands: p.hands, handWins: p.hand_wins, bidsMade: p.bids_made, bidsTotal: p.bids_total, sweeps: p.sweeps,
    owned: p.owned, equipped: p.equipped, skill: skillOf(p), guest: !!p._guest, tester: isTester(p),
    store: Object.entries(STORE).map(([id, it]) => ({ id, ...it, owned: p.owned.includes(id), locked: !!(it.level && L < it.level) })),
  };
}

function buy(p, item) {
  const it = STORE[item]; if (!it) return 'Not in the store';
  if (p.owned.includes(item)) return null;
  if (it.level && levelOf(p.xp) < it.level) return `Reach level ${it.level} to unlock this`;
  if (p.coins < it.price) return 'Not enough coins yet';
  p.coins -= it.price; p.owned = [...p.owned, item]; p.equipped = { ...p.equipped, felt: item }; save(p); return null;
}
function equip(p, item) {
  if (!p.owned.includes(item)) return 'Buy it first';
  p.equipped = { ...p.equipped, felt: item }; save(p); return null;
}

// Hand results -> XP per player
function handGains(info, seatIdx) {
  const team = seatIdx % 2, won = info.winner === team;
  let xp = XP.hand, coins = 0; let stats = { hands: 1 };
  if (won) { xp += XP.handWin; stats.hand_wins = 1; }
  if (info.bidSeat === seatIdx) { stats.bids_total = 1; if (won) { xp += XP.bidMade; stats.bids_made = 1; } }
  if (won && info.kind === 'sweep') { xp += XP.sweep; stats.sweeps = 1; }
  if (won && info.kind === 'whitewash') { xp += XP.whitewash; stats.sweeps = 1; }
  if (info.decided) { xp = 0; stats = {}; } // game decided early (Dec 19 2026): the last hand wasn't played, only the game counts
  if (info.over) {
    xp += XP.game; coins += COINS.game; stats.games = 1;
    if (info.gameWinner === team) { xp += XP.gameWin; coins += COINS.gameWin; stats.wins = 1; }
  }
  return { xp, coins, stats };
}

module.exports = {
  enabled, DEV, config: () => ({ auth: enabled || DEV, supabaseUrl: enabled ? SB_URL : '', anonKey: enabled ? ANON : '', dev: DEV && !enabled }),
  verify, load, view, isTester, deleteAccount, avOf, leaderboard, people, setPic, picData, AVATARS, award, claimDaily, buy, equip, handGains, levelOf, STORE, XP, COINS, skillOf, setSkill, loadGuest, mergeGuest, save,
};
