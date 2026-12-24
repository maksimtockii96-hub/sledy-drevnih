// Разбор матча после 3 раундов: какие были шансы у каждого и как сыграли относительно них.
// Каждый раунд много раз разыгрывают два одинаковых бота:
//  • «по всей раздаче» — с теми же картами и тем же порядком колоды, что были на самом деле;
//  • «по стартовой руке» — с теми же руками, но колода каждый раз перемешана.
// Счёт идёт по одинаковому зерну, поэтому у обоих игроков получаются одни и те же цифры.
import { ROUTES, HAND_SIZE, sortHand } from './rules.js';
import { playOutRound } from './bot.js';

function seeded(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) { h = Math.imul(h ^ str.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  let a = h >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function shuffled(a, rnd) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// Кто начинал каждый раунд матча (по правилам: первый — firstPlayer, дальше — победитель прошлого раунда)
export function starters(st) {
  const out = []; const rs = st.roundScores || [];
  let prev = typeof st.firstPlayer === 'number' ? st.firstPlayer : 0;
  out.push(prev);
  for (let i = 1; i < 3; i++) {
    const r = rs[i - 1]; if (!r) break;
    const s = r[0] > r[1] ? 0 : r[1] > r[0] ? 1 : 1 - prev;
    out.push(s); prev = s;
  }
  return out;
}

// Три раздачи этого матча из записи (если она есть в самой партии)
export function matchDeals(st) {
  const d = st.deals || [];
  const n = d.length;
  if (n >= 3 && d[n - 3].round === 1 && d[n - 2].round === 2 && d[n - 1].round === 3) return d.slice(-3);
  return null;
}

function startState(deal, starter) {
  const empty = () => ROUTES.map(() => []);
  return { phase: 'play', round: deal.round, deck: deal.deck.slice(), hands: deal.hands.map(sortHand), exp: [empty(), empty()], discard: empty(),
    turn: starter, step: 'play', justDiscarded: null, known: [[], []], totals: [0, 0], roundScores: [], hist: [], deals: [] };
}
function validDeal(d) { return d && Array.isArray(d.deck) && d.deck.length === 60 - 2 * HAND_SIZE && d.hands && d.hands[0].length === HAND_SIZE && d.hands[1].length === HAND_SIZE; }

// Асинхронно, понемногу, чтобы экран не замирал. onProgress(0..1).
export async function analyzeMatch(st, deals, key, onProgress = () => {}, N = 24) {
  if (!deals || deals.length !== 3 || !deals.every(validDeal)) return null;
  const who = starters(st); const rs = st.roundScores || [];
  const total = 3 * 2 * N; let done = 0;
  const rounds = [], diffs = [], pool = [];
  for (let r = 0; r < 3; r++) {
    const deal = deals[r];
    const rnd = seeded(`${key}:${r}`);
    const res = { full: [], start: [] };
    for (const mode of ['full', 'start']) {
      for (let i = 0; i < N; i++) {
        let s = startState(deal, who[r] ?? 0);
        if (mode === 'start') s.deck = shuffled(s.deck, rnd);
        res[mode].push(playOutRound(s, rnd));
        done++;
        if (done % 4 === 0) { onProgress(done / total); await new Promise((ok) => setTimeout(ok, 0)); }
      }
    }
    const stat = (list) => {
      let w0 = 0; const m = [0, 0], best = [-Infinity, -Infinity];
      for (const [a, b] of list) { w0 += a > b ? 1 : a === b ? 0.5 : 0; m[0] += a; m[1] += b; best[0] = Math.max(best[0], a); best[1] = Math.max(best[1], b); }
      return { p0: Math.round((100 * w0) / list.length), mean: [Math.round(m[0] / list.length), Math.round(m[1] / list.length)], best };
    };
    const f = stat(res.full), s0 = stat(res.start);
    const act = rs[r] || [0, 0];
    rounds.push({ chance: f.p0, chanceStart: s0.p0, expect: f.mean, best: f.best, actual: act });
    diffs.push(res.full.map(([a, b]) => a - b));
    for (const [a, b] of res.start) pool.push(a - b, b - a);
  }
  // Шанс выиграть весь матч перед каждым раундом: уже набранные очки + раздача этого раунда + обычные будущие раунды
  const mr = seeded(`${key}:match`);
  const pick = (a) => a[Math.floor(mr() * a.length)];
  let lead = 0;
  for (let r = 0; r < 3; r++) {
    let w = 0; const M = 4000;
    for (let i = 0; i < M; i++) {
      let d = lead + pick(diffs[r]);
      for (let k = r + 1; k < 3; k++) d += pick(pool);
      w += d > 0 ? 1 : d === 0 ? 0.5 : 0;
    }
    rounds[r].match = Math.round((100 * w) / M);
    lead += (rs[r] || [0, 0])[0] - (rs[r] || [0, 0])[1];
  }
  onProgress(1);
  return { v: 1, n: N, rounds };
}
