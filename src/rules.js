// Чистая логика игры «Следы древних». Без DOM и сети.

export const ROUTES = [
  { key: 'desert', name: 'Пустыня', icon: '☀️', color: '#e2ad1f', ink: '#fff' },
  { key: 'ocean', name: 'Океан', icon: '🌊', color: '#2a66b8', ink: '#fff' },
  { key: 'peaks', name: 'Вершины', icon: '🏔️', color: '#dfe6ec', ink: '#24323d' },
  { key: 'jungle', name: 'Джунгли', icon: '🌴', color: '#3a9443', ink: '#fff' },
  { key: 'volcano', name: 'Вулкан', icon: '🌋', color: '#c8362b', ink: '#fff' },
];
export const HAND_SIZE = 8;
export const ROUNDS = 3;
export const EXP_COST = 20;
export const BONUS_LEN = 8;
export const BONUS = 20;

// id карты: route*12 + k; k 0..2 — пари, k 3..11 — номиналы 2..10
export const cardRoute = (id) => Math.floor(id / 12);
export const cardValue = (id) => { const k = id % 12; return k < 3 ? 0 : k - 1; };
export const isWager = (id) => id % 12 < 3;

export function shuffle(arr, rnd = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function sortHand(hand) {
  return hand.slice().sort((a, b) => a - b);
}

// Кто начинает раунд: в первом — firstPlayer, дальше — набравший больше очков в прошлом раунде,
// при ничьей — тот, кто не начинал прошлый раунд.
export function starterFor(state) {
  const rs = state.roundScores || [];
  if (state.round <= 1 || !rs.length) return state.firstPlayer;
  const [a, b] = rs[rs.length - 1];
  if (a > b) return 0;
  if (b > a) return 1;
  const prev = typeof state.starter === 'number' ? state.starter : state.firstPlayer;
  return 1 - prev;
}

export function newRound(state, rnd = Math.random) {
  const deck = shuffle([...Array(ROUTES.length * 12).keys()], rnd);
  const hands = [sortHand(deck.splice(0, HAND_SIZE)), sortHand(deck.splice(0, HAND_SIZE))];
  // Запись раздачи и ходов: по ним потом можно разбирать партии
  const deals = [...(state.deals || []), { round: state.round, deck: deck.slice(), hands: hands.map((x) => x.slice()) }].slice(-9);
  const empty = () => ROUTES.map(() => []);
  return {
    ...state,
    phase: 'play',
    deck,
    hands,
    exp: [empty(), empty()],
    discard: empty(),
    turn: starterFor(state),
    starter: starterFor(state),
    turnAt: Date.now(),
    step: 'play',
    justDiscarded: null,
    last: null,
    known: [[], []],
    deals,
    hist: state.hist || [],
    roundScores: state.roundScores || [],
  };
}

export function newMatch(prev) {
  return newRound({
    round: 1,
    totals: [0, 0],
    roundScores: [],
    firstPlayer: prev && typeof prev.firstPlayer === 'number' ? 1 - prev.firstPlayer : 0,
    matchNo: prev && prev.matchNo ? prev.matchNo + 1 : 1,
    hist: prev && prev.hist ? prev.hist : [],
    deals: prev && prev.deals ? prev.deals : [],
  });
}

export function canPlayToExp(column, card) {
  const v = cardValue(card);
  const maxNum = column.reduce((m, c) => Math.max(m, cardValue(c)), 0);
  if (v === 0) return maxNum === 0;
  return v > maxNum;
}

// Очки одной экспедиции
export function scoreColumn(column) {
  if (!column.length) return { started: false, sum: 0, wagers: 0, mult: 1, bonus: 0, total: 0 };
  const sum = column.reduce((s, c) => s + cardValue(c), 0);
  const wagers = column.filter(isWager).length;
  const mult = 1 + wagers;
  const bonus = column.length >= BONUS_LEN ? BONUS : 0;
  return { started: true, sum, wagers, mult, bonus, total: (sum - EXP_COST) * mult + bonus };
}

export function scorePlayer(exp) {
  const cols = exp.map(scoreColumn);
  return { cols, total: cols.reduce((s, c) => s + c.total, 0) };
}

// Действия. Возвращают новое состояние или бросают Error с понятным текстом.
export function applyAction(state, seat, action) {
  if (state.phase !== 'play') throw new Error('Раунд не идёт');
  if (state.turn !== seat) throw new Error('Сейчас ход соперника');
  const s = structuredClone(state);
  const hand = s.hands[seat];

  if (action.type === 'play' || action.type === 'discard') {
    if (s.step !== 'play') throw new Error('Сначала возьмите карту');
    const idx = hand.indexOf(action.card);
    if (idx < 0) throw new Error('Этой карты нет в руке');
    const r = cardRoute(action.card);
    if (action.type === 'play') {
      if (!canPlayToExp(s.exp[seat][r], action.card)) {
        throw new Error(isWager(action.card)
          ? 'Рукопожатие можно класть только до первой числовой карты'
          : 'Карты выкладываются только по возрастанию');
      }
      s.exp[seat][r].push(action.card);
      s.justDiscarded = null;
    } else {
      s.discard[r].push(action.card);
      s.justDiscarded = r;
    }
    hand.splice(idx, 1);
    // Карты, взятые со стола, видели оба игрока: запоминаем, у кого они на руке
    if (s.known) s.known[seat] = s.known[seat].filter((c) => c !== action.card);
    s.step = 'draw';
    s.last = { seat, type: action.type, card: action.card };
    s.hist = [...(s.hist || []), `${seat}${action.type === 'play' ? 'p' : 'd'}${action.card}`].slice(-900);
    return s;
  }

  if (action.type === 'draw') {
    if (s.step !== 'draw') throw new Error('Сначала сыграйте или сбросьте карту');
    let card;
    if (action.from === 'deck') {
      if (!s.deck.length) throw new Error('Колода пуста');
      card = s.deck.pop();
    } else {
      const r = action.from;
      if (r === s.justDiscarded) throw new Error('Нельзя сразу забрать карту, которую вы только что сбросили');
      if (!s.discard[r] || !s.discard[r].length) throw new Error('Эта стопка пуста');
      card = s.discard[r].pop();
      s.known = s.known || [[], []];
      s.known[seat] = [...s.known[seat], card];
    }
    s.hands[seat] = sortHand([...hand, card]);
    s.last = { ...(s.last || {}), drawFrom: action.from, drewSeat: seat };
    s.hist = [...(s.hist || []), `${seat}t${action.from === 'deck' ? 'k' : action.from}`].slice(-900);
    s.justDiscarded = null;
    s.step = 'play';
    s.turn = 1 - seat;
    s.turnAt = Date.now();
    if (!s.deck.length) return finishRound(s);
    return s;
  }

  throw new Error('Неизвестное действие');
}

export function finishRound(s) {
  const sc = [scorePlayer(s.exp[0]).total, scorePlayer(s.exp[1]).total];
  s.roundScores = [...(s.roundScores || []), sc];
  s.totals = [s.totals[0] + sc[0], s.totals[1] + sc[1]];
  s.phase = s.round >= ROUNDS ? 'matchEnd' : 'roundEnd';
  return s;
}

export function nextRound(state) {
  if (state.phase !== 'roundEnd') throw new Error('Раунд ещё не закончен');
  return newRound({ ...state, round: state.round + 1 });
}
