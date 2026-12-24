// Бот «Следопыт». Решает честно: видит только то, что видел бы живой игрок —
// свою руку, все выложенные экспедиции, стопки сброса, число карт в колоде
// и карты, которые соперник у всех на глазах забрал со стола.
// Руку соперника и порядок колоды он не знает.
import { ROUTES, cardRoute, cardValue, isWager, canPlayToExp, applyAction, scorePlayer } from './rules.js';

const ALL = [...Array(ROUTES.length * 12).keys()];
const C = ROUTES.length;

// Настройки подобраны на тысячах партий (бот против бота и против аккуратного новичка)
export const DEFAULT_P = {
  pDraw: 0.3,        // на какую долю невидимых старших карт масти рассчитывать (с поправкой на время)
  startMin: 2,       // сколько полезных карт масти нужно на руке, чтобы открыть экспедицию
  startMargin: 0,    // насколько экспедиция должна обещать плюс, чтобы её открыть
  lateStart: 10,     // меньше карт в колоде — новых экспедиций не открываем
  feed: 0.5,         // насколько боимся отдать сопернику полезную карту
  feedCold: 0.25,    // то же для масти, в которой соперник пока не замечен
  wagerMargin: 6,    // рукопожатие кладём, только если масть обещает хотя бы столько без него
  coldEarly: 0.12,   // доп. страх отдать карту в масть, которую ещё никто не начал (в начале раунда)
  wagerCold: 2,      // во сколько обходится сброс рукопожатия в нетронутую масть в начале раунда
  tempo: 1,          // поправка к числу оставшихся ходов
  fracW: 1,          // вес неполного последнего хода (затягивание раунда)
  drawBias: 4,       // со стола берём только с явной выгодой
  stallPen: 1.5,       // в конце раунда каждый сброс даёт сопернику карту, чтобы тянуть время
  stallDeck: 8,      // с какого остатка колоды это учитывать
  hotConst: 3,       // цена любой карты, которую соперник может приложить к своей масти
  coldConst: 1,      // цена мелкой карты в нетронутой масти (с неё удобно начинать)
  mix: 0.4,          // насколько близкие по силе ходы считаем равными
};

const maxNum = (col) => col.reduce((m, c) => Math.max(m, cardValue(c)), 0);

function unseenCards(st, seat, hand, discard, oppKnown) {
  const seen = new Set(hand);
  for (const p of [0, 1]) for (const col of st.exp[p]) for (const c of col) seen.add(c);
  for (const pile of discard) for (const c of pile) seen.add(c);
  for (const c of oppKnown) seen.add(c);
  return ALL.filter((c) => !seen.has(c));
}

// Варианты для одной своей экспедиции: сколько она принесёт, если сыграть в неё k карт с руки.
// Возвращает массив значений value[k] (k = 0..n). При k=0 учитываются только уже выложенные карты.
function colorOptions(col, handCards, unseenNums, pDraw, canStart, P) {
  const mx = maxNum(col);
  const colSum = col.reduce((s, c) => s + cardValue(c), 0);
  const colW = col.filter(isWager).length;
  // Старшие карты полезнее при нехватке ходов: берём k самых крупных (их всё равно кладём по возрастанию)
  const nums = handCards.filter((c) => !isWager(c) && cardValue(c) > mx).map(cardValue).sort((a, b) => b - a);
  const handW = mx === 0 ? handCards.filter(isWager).length : 0;
  let extraSum = 0, extraCnt = 0;
  for (const v of unseenNums) if (v > mx) { extraSum += v * pDraw; extraCnt += pDraw; }
  const started = col.length > 0;
  const out = [];
  for (let k = 0; k <= nums.length + handW; k++) {
    let best = -Infinity;
    for (let w = 0; w <= Math.min(handW, k); w++) {
      const nk = k - w;
      if (nk > nums.length) continue;
      const sumHand = nums.slice(0, nk).reduce((a, b) => a + b, 0);
      // добор из колоды имеет смысл, только если масть всерьёз собирается
      const ex = started || nk >= 1 ? extraSum : 0;
      const exC = started || nk >= 1 ? extraCnt : 0;
      const cnt = col.length + k + exC;
      const bonus = cnt >= 8 ? 20 : cnt > 6.5 ? 20 * (cnt - 6.5) / 1.5 : 0;
      const raw = (colSum + sumHand + ex - 20);
      if (w > 0 && raw * (1 + colW) < P.wagerMargin) continue; // рукопожатие только в верную масть
      const v = (started || k > 0) ? raw * (1 + colW + w) + bonus : 0;
      if (v > best) best = v;
    }
    if (!started && k > 0) {
      // Новую экспедицию открываем только с запасом
      if (!canStart || k < P.startMin || best < P.startMargin) best = -Infinity;
    }
    out.push(best);
  }
  return { opts: out, extraCnt: started ? extraCnt : 0 };
}

function evaluate(ctx, hand, myExp, discard, deck, unseen) {
  const { P, oppExp, oppKnown, myKnown } = ctx;
  const pDraw = unseen.length ? Math.min(1, (deck / 2) / unseen.length) * P.pDraw : 0;
  const cols = [];
  for (let c = 0; c < C; c++) {
    const mine = hand.filter((x) => cardRoute(x) === c);
    const un = unseen.filter((x) => cardRoute(x) === c && !isWager(x)).map(cardValue);
    cols.push(colorOptions(myExp[c], mine, un, pDraw, deck >= P.lateStart, P));
  }
  // Распределяем оставшиеся ходы между мастями жадно по приросту очков.
  // Ходов осталось примерно deck/2 (дробно): каждая карта, взятая из колоды, отнимает полхода,
  // поэтому, когда есть что выкладывать, выгодно тянуть раунд, забирая карты со стола.
  const k = cols.map(() => 0);
  let total = cols.reduce((s, c) => s + (c.opts[0] === -Infinity ? 0 : c.opts[0]), 0);
  const budgetF = Math.max(0, (deck + P.tempo) / 2 - cols.reduce((s, c) => s + c.extraCnt, 0) * 0.5);
  let left = Math.floor(budgetF);
  const frac = budgetF - left;
  const bestStep = (maxSt) => {
    let bi = -1, bg = 0, bstep = 1;
    for (let c = 0; c < C; c++) {
      const o = cols[c].opts; const cur = o[k[c]] === -Infinity ? 0 : o[k[c]];
      // смотрим на 1..3 карты вперёд (открытие масти окупается не сразу)
      for (let st = 1; st <= 3 && k[c] + st < o.length && st <= maxSt; st++) {
        const nv = o[k[c] + st];
        if (nv === -Infinity) continue;
        const g = (nv - cur) / st;
        if (g > bg) { bg = g; bi = c; bstep = st; }
      }
    }
    return { bi, bg, bstep };
  };
  while (left > 0) {
    const { bi, bstep } = bestStep(left);
    if (bi < 0) break;
    const o = cols[bi].opts; const cur = o[k[bi]] === -Infinity ? 0 : o[k[bi]];
    total += o[k[bi] + bstep] - cur; k[bi] += bstep; left -= bstep;
  }
  // неполный последний ход засчитываем частично
  if (frac > 0) { const { bi, bg } = bestStep(1); if (bi >= 0) total += bg * frac * P.fracW; }

  // Что соперник сможет забрать с верха стопок
  for (let c = 0; c < C; c++) {
    const pile = discard[c];
    if (!pile.length) continue;
    const top = pile[pile.length - 1];
    const oc = oppExp[c];
    const oMx = maxNum(oc);
    const knownC = oppKnown.filter((x) => cardRoute(x) === c);
    const hot = oc.length > 0 || knownC.length > 0;          // соперник собирает эту масть
    const oW = oc.filter(isWager).length + (oMx === 0 ? knownC.filter(isWager).length : 0);
    // Насколько рано: в начале раунда соперник ещё успеет собрать любую масть
    const early = Math.max(0, Math.min(1, (deck - 12) / 24));
    // Сколько карт этой масти ещё может прийти сопернику (не у нас на руке, не на столе)
    const free = unseen.filter((x) => cardRoute(x) === c).length / 12;
    if (isWager(top)) {
      if (oMx === 0) total -= hot ? 9 : (deck > 20 ? 2 : 0) + P.wagerCold * early * free * 3;
    } else if (cardValue(top) > oMx) {
      const v = cardValue(top);
      const kf = hot ? P.feed : (deck > 12 ? P.feedCold : 0) + P.coldEarly * early * free * 2;
      // крупная карта в нетронутой масти — подарок: соперник может зайти в масть почти без риска
      total -= v * (1 + oW) * kf * (hot ? 1 : (v >= 6 ? 1 + (v - 5) / 5 : 0.6));
      // даже мелкая карта полезна сопернику: продолжает его масть или даёт начать новую
      total -= hot ? P.hotConst * (1 + oW) * (deck > 4 ? 1 : 0.3) : P.coldConst * early * free * 2;
    }
  }
  // Не гоняем по кругу карту, которую сами взяли со стола
  for (const c of myKnown) if (!hand.includes(c) && discard[cardRoute(c)].includes(c)) total -= 6;
  return total;
}

function drawValue(ctx, hand, myExp, discard, deck, unseen, from) {
  if (from === 'deck') {
    if (!deck) return -Infinity;
    if (ctx.P.fast) return evaluate(ctx, hand, myExp, discard, deck - 1, unseen);
    const sample = unseen.length > 20 ? unseen.filter((_, i) => i % Math.ceil(unseen.length / 20) === 0) : unseen;
    if (!sample.length) return evaluate(ctx, hand, myExp, discard, deck - 1, unseen);
    let s = 0;
    for (const c of sample) s += evaluate(ctx, [...hand, c], myExp, discard, deck - 1, unseen.filter((x) => x !== c));
    return s / sample.length;
  }
  const pile = discard[from];
  if (!pile.length) return -Infinity;
  const top = pile[pile.length - 1];
  const d2 = discard.map((p, i) => (i === from ? p.slice(0, -1) : p));
  const ctx2 = { ...ctx, myKnown: [...ctx.myKnown, top] };
  return evaluate(ctx2, [...hand, top], myExp, d2, deck, unseen) - ctx.P.drawBias; // со стола берём только с явной выгодой
}

function bestDraw(ctx, hand, myExp, discard, deck, justDiscarded) {
  const unseen = unseenCards(ctx.st, ctx.seat, hand, discard, ctx.oppKnown);
  let best = { from: 'deck', v: drawValue(ctx, hand, myExp, discard, deck, unseen, 'deck') };
  for (let c = 0; c < C; c++) {
    if (c === justDiscarded || !discard[c].length) continue;
    const v = drawValue(ctx, hand, myExp, discard, deck, unseen, c);
    if (v > best.v) best = { from: c, v };
  }
  return best;
}

export function botAction(st, seat, P = DEFAULT_P, rnd = Math.random) {
  const known = st.known || [[], []];
  const ctx = { st, seat, P, oppExp: st.exp[1 - seat], oppKnown: known[1 - seat], myKnown: known[seat] };
  const myExp = st.exp[seat];
  if (st.step === 'draw') {
    return { type: 'draw', from: bestDraw(ctx, st.hands[seat], myExp, st.discard, st.deck.length, st.justDiscarded).from };
  }
  const hand = st.hands[seat];
  let best = null;
  const all = [];
  for (const card of hand) {
    const r = cardRoute(card);
    const rest = hand.filter((x) => x !== card);
    if (canPlayToExp(myExp[r], card)) {
      const exp2 = myExp.map((col, i) => (i === r ? [...col, card] : col));
      const v = bestDraw(ctx, rest, exp2, st.discard, st.deck.length, null).v + 0.5;
      all.push({ v, action: { type: 'play', card } });
      if (!best || v > best.v) best = all[all.length - 1];
    }
    const d2 = st.discard.map((p, i) => (i === r ? [...p, card] : p));
    let v = bestDraw(ctx, rest, myExp, d2, st.deck.length, r).v;
    // Под конец лучше выложить что-нибудь, чем дать сопернику карту со стола для затягивания
    if (st.deck.length <= P.stallDeck && ctx.oppExp.some((col) => col.length && maxNum(col) < 10)) v -= P.stallPen;
    all.push({ v, action: { type: 'discard', card } });
    if (!best || v > best.v) best = all[all.length - 1];
  }
  if (P.list) return all.sort((a, b) => b.v - a.v);
  // Из почти равных ходов выбираем случайно, чтобы по ходам нельзя было угадать руку
  const close = all.filter((x) => x.v >= best.v - P.mix);
  return close[Math.floor(rnd() * close.length)].action;
}

// Случайный игрок для проверки силы бота
export function randomAction(st, seat, rnd = Math.random) {
  if (st.step === 'draw') {
    const opts = ['deck', ...[0, 1, 2, 3, 4].filter((i) => st.discard[i].length && i !== st.justDiscarded)];
    return { type: 'draw', from: opts[Math.floor(rnd() * opts.length)] };
  }
  const hand = st.hands[seat];
  const playable = hand.filter((c) => canPlayToExp(st.exp[seat][cardRoute(c)], c));
  if (playable.length && rnd() < 0.5) return { type: 'play', card: playable[Math.floor(rnd() * playable.length)] };
  return { type: 'discard', card: hand[Math.floor(rnd() * hand.length)] };
}

// ---------- Просчёт вперёд ----------
// Бот много раз разыгрывает раунд до конца при разных вариантах того, что ему не видно
// (рука соперника и порядок колоды подбираются случайно из невидимых карт — подглядывания нет).
// Ход меняется, только если просчёт надёжно показывает, что другой вариант лучше.
const FAST = { ...DEFAULT_P, fast: true, mix: 0 };
function shuffleIn(a, rnd) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function determinize(st, seat, rnd) {
  const opp = 1 - seat;
  const known = (st.known || [[], []])[opp].filter((c) => st.hands[opp].includes(c));
  const seen = new Set([...st.hands[seat], ...known]);
  for (const p of [0, 1]) for (const col of st.exp[p]) for (const c of col) seen.add(c);
  for (const pile of st.discard) for (const c of pile) seen.add(c);
  const pool = shuffleIn(ALL.filter((c) => !seen.has(c)), rnd);
  const need = st.hands[opp].length - known.length;
  const s = structuredClone(st);
  s.hands[opp] = [...known, ...pool.slice(0, need)];
  s.deck = pool.slice(need, need + st.deck.length);
  return s;
}
function rollout(s, seat, rnd) {
  let guard = 0;
  while (s.phase === 'play' && guard++ < 300) s = applyAction(s, s.turn, botAction(s, s.turn, FAST, rnd));
  return scorePlayer(s.exp[seat]).total - scorePlayer(s.exp[1 - seat]).total;
}
function* thinkGen(st, seat, opt) {
  const rnd = opt.rnd || Math.random;
  const N = opt.n || 24, margin = opt.margin ?? 3, z = opt.z ?? 2, budget = opt.ms ?? 2500;
  if (st.step === 'draw') return botAction(st, seat, DEFAULT_P, rnd);
  const all = botAction(st, seat, { ...DEFAULT_P, list: true });
  const cands = all.filter((x) => x.v >= all[0].v - margin).slice(0, opt.k || 4);
  if (cands.length === 1 || st.deck.length <= 1) return botAction(st, seat, DEFAULT_P, rnd);
  const diffs = cands.map(() => []);
  const t0 = Date.now();
  for (let it = 0; it < N; it++) {
    const base = determinize(st, seat, rnd);
    const res = cands.map((c) => { let s = applyAction(base, seat, c.action); if (s.phase === 'play') s = applyAction(s, seat, botAction(s, seat, FAST, rnd)); return rollout(s, seat, rnd); });
    for (let i = 1; i < cands.length; i++) diffs[i].push(res[i] - res[0]);
    if (Date.now() - t0 > budget && it >= 8) break;
    yield;
  }
  let bi = 0, bm = 0;
  for (let i = 1; i < cands.length; i++) {
    const d = diffs[i], m = d.reduce((a, b) => a + b, 0) / d.length;
    const sd = Math.sqrt(d.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, d.length - 1));
    if (m > Math.max(1, z * sd / Math.sqrt(d.length)) && m > bm) { bm = m; bi = i; }
  }
  return bi === 0 ? botAction(st, seat, DEFAULT_P, rnd) : cands[bi].action;
}
// Асинхронно, чтобы экран не замирал, пока бот думает
export async function thinkAction(st, seat, opt = {}) {
  const g = thinkGen(st, seat, opt);
  for (;;) { const r = g.next(); if (r.done) return r.value; await new Promise((res) => setTimeout(res, 0)); }
}
// То же сразу — для проверок
export function thinkActionSync(st, seat, opt = {}) {
  const g = thinkGen(st, seat, opt);
  for (;;) { const r = g.next(); if (r.done) return r.value; }
}

// Разыграть раунд до конца двумя одинаковыми ботами (для разбора матча). Возвращает очки [место 0, место 1].
export function playOutRound(s, rnd) {
  const P = { ...FAST, mix: DEFAULT_P.mix };
  let guard = 0;
  while (s.phase === 'play' && guard++ < 300) s = applyAction(s, s.turn, botAction(s, s.turn, P, rnd));
  return [scorePlayer(s.exp[0]).total, scorePlayer(s.exp[1]).total];
}
