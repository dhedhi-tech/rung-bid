// Declare victory (manager, Dec 19 2026): "baqi sab hamare".
// The rule (manager, same day): a Declare must be a 100% win. The cards shown must win the tricks still needed
// whatever ORDER they are played in, whatever the other players hold and whatever they play. No counting, no right
// order, no skill: if the player played them himself, carelessly, they would still win. So the button never helps
// the player (it never says "lead your trumps first", never hints that the trumps left outside are few).
// Judged only from what the player sees: his own cards (Khul: the bid winner plays both his hands), the open hand
// in Khul, and the cards already played. Everything else is "unseen" and could be in any other player's hand.
//
// A card counts ("sure") only when it wins whenever it is led:
// - a trump: no unseen trump of the same or higher rank (2 decks: the identical card played later wins);
// - a side-suit card: no unseen card of that suit of the same or higher rank AND no unseen trump at all
//   (any hidden trump could cut it, e.g. if it is played first);
// - never a joker (a joker can't be led; holding only jokers on lead gives the trick away);
// - and no unseen joker anywhere (it could flip any trick).
// Then every order is tried: each sure card the player could lead, every card his other hand could follow with
// (Khul: the open hand may waste a winner on the same trick, or throw its joker), every card of an open hand
// played by the other side, and every unseen card. Not a single line may give the other team a needed trick.
const isJ = c => c.s === 'J';

function plan(o) {
  // o: { n, trump, hands: {seat: cards}, ctrl: [seats we play], adv: [seats whose cards we see but don't play],
  //      unknown: [other seats], sizes: {seat: hand size}, pool: unseen cards, lead: seat on lead, k, budget, ms }
  // budget / ms: the check never holds up the server; when it runs out there is simply no Declare this trick.
  const T = o.trump, n = o.n, budget = o.budget || 20000, ms = o.ms || 12, t0 = Date.now();
  if (!o.k || o.k < 1) return null;
  if (o.pool.some(isJ)) return null;
  const maxU = {};
  for (const c of o.pool) if (!maxU[c.s] || c.r > maxU[c.s]) maxU[c.s] = c.r;
  const uT = o.pool.filter(c => c.s === T).length;
  const sure = c => !isJ(c) && (c.s === T ? (maxU[T] || 0) < c.r : uT === 0 && (maxU[c.s] || 0) < c.r);
  const ctrl = new Set(o.ctrl), adv = new Set(o.adv || []);
  if (o.ctrl.flatMap(s => o.hands[s] || []).filter(sure).length < o.k) return null; // quick count: too few sure cards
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
  // Can an unseen card beat our winning card w? (unseen trumps are never assumed gone)
  const unseenBeats = w => (w.s === T ? (maxU[T] || 0) >= w.r : uT > 0 || (maxU[w.s] || 0) >= w.r);

  // Every sure card the leader could lead must work (for all); returns the first line's winners (for showing) or null
  function solve(hands, leader, kk) {
    if (kk === 0) return [];
    if (++nodes > budget || ((nodes & 63) === 0 && Date.now() - t0 > ms)) throw BUDGET;
    const mk = kk + '|' + leader + '|' + Object.keys(hands).sort().map(s => s + ':' + hands[s].map(key).sort().join(',')).join(';');
    if (memo.has(mk)) return memo.get(mk);
    const leads = order(uniq(hands[leader].filter(sure)));
    let first = null, ok = leads.length > 0;
    for (const c of leads) {
      const r = trick(leader, kk, [{ seat: leader, card: c }], { ...hands, [leader]: without(hands[leader], c) }, 1);
      if (!r) { ok = false; break; }
      if (!first) first = r;
    }
    const res = ok ? first : null;
    memo.set(mk, res);
    return res;
  }
  // Seats play in order from the leader: our other hand (Khul) and the open hand of the other side: every legal card;
  // unknown seats: judged in finish() against what is unseen
  function trick(leader, kk, played, hands, pos) {
    if (pos === n) return finish(kk, played, hands);
    const seat = (leader + pos) % n, lead = played[0].card.s;
    if (ctrl.has(seat) || adv.has(seat)) {
      let first = null;
      for (const c of uniq(legal(hands[seat], lead))) {
        const r = trick(leader, kk, [...played, { seat, card: c }], { ...hands, [seat]: without(hands[seat], c) }, pos + 1);
        if (!r) return null;
        if (!first) first = r;
      }
      return first;
    }
    return trick(leader, kk, played, hands, pos + 1);
  }
  function finish(kk, played, hands) {
    if (played.some(t => isJ(t.card))) return null; // a joker flips or cancels: never sure
    let w = played[0];
    for (let i = 1; i < played.length; i++) if (beats(played[i].card, w.card)) w = played[i];
    if (!ctrl.has(w.seat) || w.seat % 2 !== team) return null;
    if (unseenBeats(w.card)) return null;
    const rest = solve(hands, w.seat, kk - 1);
    return rest ? [{ win: w.card, ours: played.filter(t => ctrl.has(t.seat)) }, ...rest] : null;
  }

  const start = {};
  for (const s of [...ctrl, ...adv]) start[s] = (o.hands[s] || []).slice();
  try { const path = solve(start, o.lead, o.k); return path ? { win: path.map(t => t.win), moves: path.map(t => t.ours), sure: o.ctrl.flatMap(s => o.hands[s] || []).filter(sure), nodes } : null; }
  catch (e) { if (e === BUDGET) return null; throw e; }
}

module.exports = { plan };
