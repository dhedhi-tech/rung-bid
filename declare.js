// Declare victory (manager, Dec 19 2026): "baqi sab hamare".
// Can a player on lead win the next k tricks in a row for sure, seeing only what they can see?
// What they see: their own cards (in Khul the bid winner also plays the open hand, so both of his hands),
// the open hand in Khul (for the defenders), and the cards already played. Everything else is "unseen":
// any unseen card could be in any other player's hand, and every other player (partner included) may play
// any legal card. The plan only counts when not a single one of those ways lets anyone else take a trick.
//
// Rules kept on the safe side:
// - An unseen joker (a joker not yet played and not in our own hands) can flip any trick: no declare.
// - A trick with any joker in it (ours forced, or the open hand's) counts as lost.
// - Our jokers are never led (a joker can't be led; holding only jokers on lead gives the trick away).
// - An unseen card of the same suit and the same or higher rank beats us (2 decks: the identical card played last wins).
// - Unseen trumps: the most any one other player can hold is m = min(unseen trumps, their hand size). Each trump lead
//   takes at least one from every player who has any (they must follow suit), so m drops by one per trump lead.
//   While m > 0 a side-suit card can be cut, so it never counts.
// - Unseen cards are never taken away, except trumps through m: anything still unseen may still be out.
const isJ = c => c.s === 'J';

function plan(o) {
  // o: { n, trump, hands: {seat: cards}, ctrl: [seats we play], adv: [seats whose cards we see but don't play],
  //      unknown: [other seats], sizes: {seat: hand size}, pool: unseen cards, lead: seat on lead, k, budget }
  // budget / ms: the check never holds up the server; when it runs out there is simply no Declare this trick (cards get fewer, it tries again)
  const T = o.trump, n = o.n, budget = o.budget || 20000, ms = o.ms || 12, t0 = Date.now();
  if (!o.k || o.k < 1) return null;
  if (o.pool.some(isJ)) return null;
  const maxU = {};
  for (const c of o.pool) if (!maxU[c.s] || c.r > maxU[c.s]) maxU[c.s] = c.r;
  // Quick count: only our trumps and side cards above every unseen card of their suit can ever win; too few = no
  const could = o.ctrl.flatMap(s => o.hands[s] || []).filter(c => !isJ(c) && (c.s === T || c.r > (maxU[c.s] || 0))).length;
  if (could < o.k) return null;
  const uT = o.pool.filter(c => c.s === T).length;
  const hMax = o.unknown.length ? Math.max(...o.unknown.map(s => o.sizes[s] || 0)) : 0;
  const m0 = Math.min(uT, hMax);
  const ctrl = new Set(o.ctrl), adv = new Set(o.adv || []);
  const team = o.lead % 2;
  let nodes = 0;
  const memo = new Map();
  const BUDGET = {};

  const legal = (hand, lead) => {
    if (!lead) { const nj = hand.filter(c => !isJ(c)); return nj.length ? nj : hand; }
    const f = hand.filter(c => c.s === lead); return f.length ? f : hand;
  };
  const beats = (c, b) => (c.s === b.s ? c.r >= b.r : c.s === T); // same as the game: the identical card played later wins
  const key = c => c.s + c.r;
  const uniq = cs => { const seen = new Set(); return cs.filter(c => { const k = key(c); if (seen.has(k)) return false; seen.add(k); return true; }); };
  const order = cs => cs.slice().sort((a, b) => (b.s === T) - (a.s === T) || b.r - a.r);
  const without = (hand, c) => { const i = hand.findIndex(x => x.id === c.id); const h = hand.slice(); h.splice(i, 1); return h; };
  // Does an unseen card beat our winning card w?
  const unseenBeats = (w, m) => (w.s === T ? m > 0 && (maxU[T] || 0) >= w.r : m > 0 || (maxU[w.s] || 0) >= w.r);

  // The trick: seats play in order from the leader. Our seats: we pick (exists); open hand: every legal card (for all);
  // unknown seats: checked at the end against what is unseen. Returns the winning cards per trick (plan) or null.
  function solve(hands, leader, m, kk) {
    if (kk === 0) return [];
    if (++nodes > budget || ((nodes & 63) === 0 && Date.now() - t0 > ms)) throw BUDGET;
    const mk = kk + '|' + leader + '|' + m + '|' + Object.keys(hands).sort().map(s => s + ':' + hands[s].map(key).sort().join(',')).join(';');
    if (memo.has(mk)) return memo.get(mk);
    let res = null;
    const leads = order(uniq(legal(hands[leader], null).filter(c => !isJ(c))));
    for (const c of leads) {
      res = trick(hands, leader, m, kk, [{ seat: leader, card: c }], { ...hands, [leader]: without(hands[leader], c) }, 1);
      if (res) break;
    }
    memo.set(mk, res);
    return res;
  }
  function trick(hands0, leader, m, kk, played, hands, pos) {
    if (pos === n) return finish(leader, m, kk, played, hands);
    const seat = (leader + pos) % n, lead = played[0].card.s;
    if (ctrl.has(seat)) {
      const opts = order(uniq(legal(hands[seat], lead))); // follow: the top card (to win) first, then the lowest up (to keep winners)
      for (const c of opts.length > 2 ? [opts[0], ...opts.slice(1).reverse()] : opts) {
        const r = trick(hands0, leader, m, kk, [...played, { seat, card: c }], { ...hands, [seat]: without(hands[seat], c) }, pos + 1);
        if (r) return r;
      }
      return null;
    }
    if (adv.has(seat)) {
      let first = null;
      for (const c of uniq(legal(hands[seat], lead))) {
        const r = trick(hands0, leader, m, kk, [...played, { seat, card: c }], { ...hands, [seat]: without(hands[seat], c) }, pos + 1);
        if (!r) return null;
        if (!first) first = r;
      }
      return first;
    }
    return trick(hands0, leader, m, kk, played, hands, pos + 1); // unknown seat: judged in finish()
  }
  function finish(leader, m, kk, played, hands) {
    if (played.some(t => isJ(t.card))) return null;
    let w = played[0];
    for (let i = 1; i < played.length; i++) if (beats(played[i].card, w.card)) w = played[i];
    if (!ctrl.has(w.seat) || w.seat % 2 !== team) return null;
    if (unseenBeats(w.card, m)) return null;
    const m2 = played[0].card.s === T ? Math.max(0, m - 1) : m;
    const rest = solve(hands, w.seat, m2, kk - 1);
    return rest ? [{ win: w.card, ours: played.filter(t => ctrl.has(t.seat)) }, ...rest] : null;
  }

  const start = {};
  for (const s of [...ctrl, ...adv]) start[s] = (o.hands[s] || []).slice();
  try { const path = solve(start, o.lead, m0, o.k); return path ? { win: path.map(t => t.win), moves: path.map(t => t.ours), fixed: !adv.size, nodes } : null; }
  catch (e) { if (e === BUDGET) return null; throw e; }
}

module.exports = { plan };
