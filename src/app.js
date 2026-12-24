import {
  ROUTES, ROUNDS, EXP_COST, BONUS_LEN, BONUS, cardRoute, cardValue, isWager,
  canPlayToExp, scoreColumn, scorePlayer, applyAction, newMatch, nextRound,
} from './rules.js';
import { createBackend } from './net.js';
import { injectCardArt } from './art.js';
import { sfx, isMuted, setMuted } from './sound.js';
import { chat } from './chat.js';
import { botAction, thinkAction } from './bot.js';
import { radio } from './radio.js';
import { analyzeMatch, matchDeals } from './analysis.js';

injectCardArt(ROUTES);

const api = createBackend();
const $app = document.getElementById('app');

let user = null;
let game = null;          // строка из таблицы games
let seat = 0;
let selected = null;
let busy = false;
let unsub = null;
let pollTimer = null;
let flash = '';
let flashTimer = null;
let recovery = false;
let modal = null;         // 'rules' | null
let dismissedEnd = null;
let viewCol = null;    // просмотр экспедиции: { s: место игрока, c: масть }
let bannerUntil = 0;
let nudgeKey = null;
let nudgeAt = 0;
let nudgeRang = false;
let justDrew = null;
let unread = 0;
let typingUntil = 0;
let typingTimer = null;

function onTyping(p) {
  if (!game || !p || p.author === user.id) return;
  const was = Date.now() < typingUntil;
  typingUntil = Date.now() + 3500;
  const name = (seat === 0 ? game.guest_name : game.host_name) || 'Соперник';
  chat.setTyping(name);
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => { typingUntil = 0; chat.setTyping(null); render(); }, 3600);
  if (!was) render();
}
let turnKey = null;     // чей ход и в каком раунде мы отслеживаем
let turnSince = 0;      // когда (по нашим часам) начался текущий ход
let tickTimer = null;
let tickHi = false;

const TICK_AFTER = 40;  // секунд до начала тиканья

function fmtClock(sec) { return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); }

function syncTurnClock() {
  const st = game && game.state;
  if (!st || st.phase !== 'play' || !game.guest) { turnKey = null; return; }
  const key = game.id + ':' + st.round + ':' + st.matchNo + ':' + st.turn + ':' + (st.turnAt || 0);
  if (key !== turnKey) {
    const fromState = st.turnAt ? Math.min(Date.now(), st.turnAt) : Date.now();
    // при открытии партии берём время из состояния, при живой смене хода — свои часы
    turnSince = turnKey === null ? fromState : Date.now();
    turnKey = key;
  }
}

function elapsedSec() { return Math.max(0, Math.floor((Date.now() - turnSince) / 1000)); }

// Обновляем только текст таймера, не перерисовывая стол
setInterval(() => {
  const el = document.querySelector('.turn-timer');
  if (!el || turnKey === null) return;
  const e = elapsedSec();
  el.textContent = '⏱ ' + fmtClock(e);
  el.classList.toggle('late', e >= TICK_AFTER);
}, 500);

function scheduleTick() {
  clearTimeout(tickTimer);
  const st = game && game.state;
  const mine = st && st.phase === 'play' && st.turn === seat && turnKey !== null;
  const e = (Date.now() - turnSince) / 1000;
  if (!mine) { tickTimer = setTimeout(scheduleTick, 1000); return; }
  if (e < TICK_AFTER) { tickTimer = setTimeout(scheduleTick, Math.min(1000, (TICK_AFTER - e) * 1000 + 20)); return; }
  tickHi = !tickHi;
  sfx.tick(tickHi);
  // с каждой секундой после 40 тиканье немного ускоряется: от 1 раза в секунду до 4
  const interval = Math.max(250, 1000 - (e - TICK_AFTER) * 20);
  tickTimer = setTimeout(scheduleTick, interval);
}
scheduleTick();

function onMessage(m, isUpdate) {
  if (!game || m.game_id !== game.id) return;
  if (isUpdate) { chat.update(m); return; }
  const fresh = chat.add(m);
  if (fresh && m.author !== user.id) { typingUntil = 0; chat.setTyping(null); if (chat.open) sfx.msg(); }
  if (fresh && m.author !== user.id && !chat.open) { unread++; sfx.msg(); render(); }
}
chat.onHide = () => render();

async function loadMessages(silent) {
  if (!game || !api.listMessages) return;
  try {
    const ms = await api.listMessages(game.id);
    ms.forEach((m) => { const f = chat.add(m); if (f && silent && m.author !== user.id && !chat.open) { unread++; sfx.msg(); } });
    if (!ms.length) chat.setEmptyHint('Здесь можно переписываться во время игры.');
    if (silent) render();
  } catch (ex) { if (!silent) chat.setEmptyHint('Чат пока не подключён (нужно выполнить SQL для чата).'); }
}

// Звуки и баннер по изменению состояния партии
function react(prev, next, prevGuest, nextGuest) {
  if (!prev) return;
  if (prev.hands && next.hands && prev.phase === 'play' && next.hands[seat].length > prev.hands[seat].length) {
    const had = new Set(prev.hands[seat]);
    justDrew = next.hands[seat].find((c) => !had.has(c)) ?? null;
  }
  if (!prevGuest && nextGuest && seat === 0) sfx.join();
  const dealt = next.phase === 'play' && next.deck && next.deck.length === 44 && (prev.phase !== 'play' || prev.round !== next.round || prev.matchNo !== next.matchNo || !prev.deck || prev.deck.length !== 44);
  if (dealt) sfx.shuffle();
  else if (next.last && JSON.stringify(next.last) !== JSON.stringify(prev.last) && next.last.seat !== seat) sfx.card();
  const myTurnNow = next.phase === 'play' && next.turn === seat;
  const myTurnBefore = prev.phase === 'play' && prev.turn === seat;
  if (myTurnNow && !myTurnBefore) {
    setTimeout(() => sfx.turn(), dealt ? 900 : 250);
    bannerUntil = Date.now() + 1800;
    setTimeout(() => render(), 1850);
  }
}

// ---------- DOM helper ----------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
// Экран перерисовывается целиком (таймер, ходы, чат), поэтому прокрутку открытого окна сохраняем
const modalKey = (m) => m && (m.className + '|' + (m.querySelector('h2')?.textContent || ''));
const mount = (...nodes) => {
  document.body.classList.toggle('in-game', !!(nodes[0] && nodes[0].classList && nodes[0].classList.contains('game')));
  const old = $app.querySelector('.modal'), key = modalKey(old), top = old ? old.scrollTop : 0;
  $app.replaceChildren(...nodes);
  if (top) { const m = $app.querySelector('.modal'); if (m && modalKey(m) === key) m.scrollTop = top; }
};

function toast(msg) {
  flash = msg;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { flash = ''; render(); }, 3500);
  render();
}

// ---------- Карты ----------
function cardEl(id, opts = {}) {
  const ri = cardRoute(id);
  const r = ROUTES[ri];
  const w = isWager(id);
  const cls = ['card', 'r-' + ri, opts.size || '', w ? 'wager' : '', opts.selected ? 'selected' : '', opts.fresh ? 'fresh' : '', opts.flip ? 'flip' : '', opts.cls || ''].join(' ');
  return h('div', { class: cls, style: opts.style, onclick: opts.onclick, 'data-card': id, title: `${r.name}: ${w ? 'рукопожатие' : cardValue(id)}` },
    h('div', { class: 'art art-' + ri }),
    w ? h('div', { class: 'medal' }, '🤝') : null,
    h('span', { class: 'cv' }, w ? '🤝' : String(cardValue(id))),
    opts.size === 'big' ? h('span', { class: 'cv2' }, w ? '×' : String(cardValue(id))) : null,
  );
}

function fmtScore(n) { return n > 0 ? '+' + n : n < 0 ? '−' + Math.abs(n) : '0'; }
function formula(sc) {
  if (!sc.started) return '—';
  let s = `(${sc.sum}−${EXP_COST})`;
  if (sc.mult > 1) s += `×${sc.mult}`;
  if (sc.bonus) s += `+${sc.bonus}`;
  return s + ' = ' + fmtScore(sc.total);
}

// ---------- Экраны входа ----------
function renderAuth(mode = 'login', note = '') {
  let email = localStorage.getItem('lastEmail') || '';
  const err = h('div', { class: 'err' });
  const info = h('div', { class: 'info' }, note);
  const emailIn = h('input', { type: 'email', placeholder: 'Почта', autocomplete: 'email', value: email, required: true });
  const passIn = h('input', { type: 'password', placeholder: mode === 'register' ? 'Пароль (от 6 символов)' : 'Пароль', autocomplete: mode === 'register' ? 'new-password' : 'current-password', required: true, minlength: 6 });
  const nameIn = h('input', { type: 'text', placeholder: 'Имя в игре', maxlength: 20, required: true, autocomplete: 'nickname' });
  const btn = h('button', { class: 'btn primary', type: 'submit' }, mode === 'register' ? 'Зарегистрироваться' : mode === 'reset' ? 'Прислать ссылку' : 'Войти');

  const form = h('form', {
    class: 'auth-form',
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = ''; btn.disabled = true;
      const em = emailIn.value.trim();
      localStorage.setItem('lastEmail', em);
      try {
        if (mode === 'register') {
          const r = await api.signUp(em, passIn.value, nameIn.value.trim());
          if (r.demoAutoLogin) { await api.signIn(em, passIn.value); return; }
          if (r.needConfirm) {
            renderConfirmSent(em);
            return;
          }
        } else if (mode === 'reset') {
          await api.resetPassword(em);
          renderAuth('login', 'Если такая почта зарегистрирована, на неё пришла ссылка для смены пароля.');
          return;
        } else {
          await api.signIn(em, passIn.value);
        }
      } catch (ex) { err.textContent = ex.message; }
      btn.disabled = false;
    },
  },
  mode === 'register' ? nameIn : null,
  emailIn,
  mode !== 'reset' ? passIn : null,
  btn, err);

  const tabs = h('div', { class: 'tabs' },
    h('button', { class: 'tab' + (mode === 'login' ? ' on' : ''), onclick: () => renderAuth('login') }, 'Вход'),
    h('button', { class: 'tab' + (mode === 'register' ? ' on' : ''), onclick: () => renderAuth('register') }, 'Регистрация'),
  );
  mount(h('div', { class: 'screen center' },
    logo(),
    h('div', { class: 'panel' }, tabs, info, form,
      mode === 'login' ? h('button', { class: 'link', onclick: () => renderAuth('reset') }, 'Забыли пароль?') : null,
      api.kind === 'demo' ? h('div', { class: 'hint small' }, 'Демо-режим: данные хранятся только в этом браузере.') : null,
    ),
    h('button', { class: 'link', onclick: () => { modal = 'rules'; render(); } }, 'Правила игры'),
    modal === 'rules' ? rulesModal() : null,
  ));
}

function renderConfirmSent(email) {
  const msg = h('div', { class: 'info' });
  mount(h('div', { class: 'screen center' }, logo(), h('div', { class: 'panel' },
    h('h2', null, 'Проверьте почту'),
    h('p', null, 'Мы отправили письмо на ', h('b', null, email), '. Откройте ссылку из письма, чтобы подтвердить почту. После этого вы войдёте автоматически, либо войдите здесь по паролю.'),
    h('p', { class: 'small' }, 'Письма нет? Загляните в «Спам». Письмо приходит от Supabase.'),
    msg,
    h('button', { class: 'btn', onclick: async (e) => {
      e.target.disabled = true;
      try { await api.resend(email); msg.textContent = 'Письмо отправлено ещё раз.'; } catch (ex) { msg.textContent = ex.message; }
      setTimeout(() => { e.target.disabled = false; }, 30000);
    } }, 'Отправить ещё раз'),
    h('button', { class: 'btn primary', onclick: () => renderAuth('login') }, 'Ко входу'),
  )));
}

function renderNewPassword() {
  const pass = h('input', { type: 'password', placeholder: 'Новый пароль (от 6 символов)', minlength: 6, required: true, autocomplete: 'new-password' });
  const err = h('div', { class: 'err' });
  mount(h('div', { class: 'screen center' }, logo(), h('div', { class: 'panel' },
    h('h2', null, 'Новый пароль'),
    h('form', { class: 'auth-form', onsubmit: async (e) => {
      e.preventDefault();
      try { await api.updatePassword(pass.value); recovery = false; toast('Пароль изменён'); route(); } catch (ex) { err.textContent = ex.message; }
    } }, pass, h('button', { class: 'btn primary' }, 'Сохранить'), err),
  )));
}

function logo() {
  return h('div', { class: 'logo' },
    h('div', { class: 'logo-mark' }, '🧭'),
    h('h1', null, 'Следы древних'),
    h('div', { class: 'tagline' }, 'карточная игра об экспедициях на двоих'),
  );
}

// ---------- Главная ----------
async function renderHome() {
  stopGame();
  const list = h('div', { class: 'games' }, h('div', { class: 'hint' }, 'Загрузка…'));
  const codeIn = h('input', { type: 'text', placeholder: 'Код комнаты', maxlength: 6, autocapitalize: 'characters', class: 'code-in' });
  const err = h('div', { class: 'err' });

  mount(h('div', { class: 'screen' },
    h('header', { class: 'topbar' },
      h('div', { class: 'brand' }, '🧭 Следы древних'),
      h('div', { class: 'who' }, user.name, ' ', h('button', { class: 'link', onclick: () => api.signOut() }, 'Выйти')),
    ),
    h('div', { class: 'panel' },
      h('div', { class: 'mode-row' },
        h('button', { class: 'btn primary big', onclick: createGame }, '👥 Играть с другом'),
        h('button', { class: 'btn big bot-btn', onclick: () => { location.hash = '#/bot'; } }, '🤖 Играть с ботом')),
      h('form', { class: 'join-row', onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = '';
        if (!codeIn.value.trim()) return;
        try { const g = await api.joinGame(codeIn.value, user.name); location.hash = '#/game/' + g.id; } catch (ex) { err.textContent = ex.message; }
      } }, codeIn, h('button', { class: 'btn' }, 'Войти по коду')),
      err,
    ),
    h('h3', null, 'Мои партии'),
    list,
    h('button', { class: 'btn stats-btn', onclick: () => { location.hash = '#/stats'; } }, '📊 Статистика'),
    h('button', { class: 'link', onclick: () => { modal = 'rules'; render(); } }, 'Правила игры'),
    flash ? h('div', { class: 'toast' }, flash) : null,
    modal === 'rules' ? rulesModal() : null,
  ));

  try {
    const games = await api.listGames();
    const bg = loadBotGame();
    if (bg) recordResult(bg);
    const items = games.map(gameItem);
    if (bg) items.unshift(botItem(bg));
    list.replaceChildren(...(items.length ? items : [h('div', { class: 'hint' }, 'Пока нет партий. Создайте игру и отправьте другу ссылку или сыграйте с ботом.')]));
  } catch (ex) { list.replaceChildren(h('div', { class: 'err' }, ex.message)); }
}

// ---------- Статистика ----------
let statPeriod = 'week', statOffset = 0, statRows = null;
const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
let statFrom = isoDay(new Date(Date.now() - 6 * 864e5)), statTo = isoDay(new Date());
const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const MON_SHORT = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
function statRange() {
  const now = new Date();
  if (statPeriod === 'week') {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7) - 7 * statOffset);
    const e = new Date(d); e.setDate(e.getDate() + 7);
    const last = new Date(e); last.setDate(last.getDate() - 1);
    const label = d.getMonth() === last.getMonth()
      ? `${d.getDate()}–${last.getDate()} ${MON_SHORT[d.getMonth()]}`
      : `${d.getDate()} ${MON_SHORT[d.getMonth()]} – ${last.getDate()} ${MON_SHORT[last.getMonth()]}`;
    return { from: d, to: e, label: statOffset === 0 ? 'Эта неделя · ' + label : label };
  }
  if (statPeriod === 'month') {
    const d = new Date(now.getFullYear(), now.getMonth() - statOffset, 1);
    const e = new Date(d.getFullYear(), d.getMonth() + 1, 1);
    return { from: d, to: e, label: `${MONTHS[d.getMonth()]} ${d.getFullYear()}` };
  }
  if (statPeriod === 'custom') {
    const [a, b] = [statFrom, statTo].sort();
    const d = new Date(a + 'T00:00'), e = new Date(b + 'T00:00'); e.setDate(e.getDate() + 1);
    return { from: d, to: e, label: '' };
  }
  return { from: null, to: null, label: 'За всё время' };
}
function statSummary(rows) {
  // Смотрим со своей стороны: «я» и соперник, по каждому сопернику отдельно
  const groups = new Map();
  for (const r of rows) {
    const mine = r.p1 === user.id ? 0 : 1;
    const oppId = r.kind === 'bot' ? 'bot' : (mine === 0 ? r.p2 : r.p1) || '?';
    const oppName = mine === 0 ? r.p2_name : r.p1_name;
    let g = groups.get(oppId);
    if (!g) groups.set(oppId, g = { name: oppName, bot: r.kind === 'bot', played: 0, w: [0, 0], draw: 0, rw: [0, 0], rounds: 0, pts: [0, 0], best: [null, null], last: r.updated_at, bestMatch: [null, null], bigWin: [0, 0], bigWinScore: ['', ''], streak: null, streakN: 0, streakDone: false, skR: 0, sk: [0, 0], upset: [0, 0] });
    for (const rs of r.rounds || []) {
      const a = rs[mine], b = rs[1 - mine];
      g.rounds++; g.pts[0] += a; g.pts[1] += b;
      if (a > b) g.rw[0]++; else if (b > a) g.rw[1]++;
      g.best[0] = g.best[0] === null ? a : Math.max(g.best[0], a);
      g.best[1] = g.best[1] === null ? b : Math.max(g.best[1], b);
    }
    if (r.analysis && Array.isArray(r.analysis.rounds)) {
      for (const x of r.analysis.rounds) {
        g.skR++;
        g.sk[0] += x.actual[mine] - x.expect[mine]; g.sk[1] += x.actual[1 - mine] - x.expect[1 - mine];
        const c = mine === 0 ? x.chance : 100 - x.chance;   // мой шанс выиграть раунд по раздаче
        if (c < 40 && x.actual[mine] > x.actual[1 - mine]) g.upset[0]++;
        if (100 - c < 40 && x.actual[1 - mine] > x.actual[mine]) g.upset[1]++;
      }
    }
    if (r.finished) {
      g.played++;
      const a = mine === 0 ? r.score1 : r.score2, b = mine === 0 ? r.score2 : r.score1;
      if (a > b) g.w[0]++; else if (b > a) g.w[1]++; else g.draw++;
      g.bestMatch[0] = g.bestMatch[0] === null ? a : Math.max(g.bestMatch[0], a);
      g.bestMatch[1] = g.bestMatch[1] === null ? b : Math.max(g.bestMatch[1], b);
      if (a > b && a - b > g.bigWin[0]) { g.bigWin[0] = a - b; g.bigWinScore[0] = `${a}:${b}`; }
      if (b > a && b - a > g.bigWin[1]) { g.bigWin[1] = b - a; g.bigWinScore[1] = `${b}:${a}`; }
      // серия: матчи идут от новых к старым, считаем подряд одинаковые итоги
      const res = a > b ? 'w' : b > a ? 'l' : 'd';
      if (!g.streakDone) { if (g.streak === null || g.streak === res) { g.streak = res; g.streakN++; } else g.streakDone = true; }
    }
  }
  return [...groups.values()].sort((x, y) => (x.bot - y.bot) || y.last.localeCompare(x.last));
}
function plural(n, one, few, many) { const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many; }
function fmtDay(iso) { const d = new Date(iso); return `${d.getDate()} ${MON_SHORT[d.getMonth()]}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; }
async function renderStats() {
  const body = h('div', { class: 'stats-body' }, h('div', { class: 'hint' }, 'Загрузка…'));
  const tab = (k, t) => h('button', { class: 'seg' + (statPeriod === k ? ' on' : ''), onclick: () => { statPeriod = k; statOffset = 0; renderStats(); } }, t);
  const rg = statRange();
  mount(h('div', { class: 'screen' },
    h('header', { class: 'topbar' },
      h('button', { class: 'icon-btn', onclick: () => { location.hash = '#/'; }, 'aria-label': 'Назад' }, '←'),
      h('div', { class: 'brand' }, '📊 Статистика'),
      h('div', null)),
    h('div', { class: 'seg-row' }, tab('week', 'Неделя'), tab('month', 'Месяц'), tab('custom', 'Даты'), tab('all', 'Всё')),
    statPeriod === 'custom' ? h('div', { class: 'period-row dates' },
      h('label', null, 'с ', h('input', { type: 'date', value: statFrom, max: isoDay(new Date()), onchange: (e) => { if (e.target.value) { statFrom = e.target.value; renderStats(); } } })),
      h('label', null, 'по ', h('input', { type: 'date', value: statTo, max: isoDay(new Date()), onchange: (e) => { if (e.target.value) { statTo = e.target.value; renderStats(); } } }))) :
    h('div', { class: 'period-row' },
      statPeriod !== 'all' ? h('button', { class: 'icon-btn', onclick: () => { statOffset++; renderStats(); }, 'aria-label': 'Раньше' }, '‹') : h('span'),
      h('div', { class: 'period-label' }, rg.label),
      statPeriod !== 'all' && statOffset > 0 ? h('button', { class: 'icon-btn', onclick: () => { statOffset--; renderStats(); }, 'aria-label': 'Позже' }, '›') : h('span', { class: 'icon-sp' })),
    body,
  ));
  try {
    if (!statRows) statRows = await api.listResults();
    else api.listResults().then((r) => { if (JSON.stringify(r) !== JSON.stringify(statRows)) { statRows = r; if (location.hash === '#/stats') renderStats(); } }).catch(() => {});
  } catch (ex) {
    body.replaceChildren(h('div', { class: 'err' }, /match_results|schema cache|does not exist/.test(ex.message) ? 'Статистика ещё не подключена на сервере.' : ex.message));
    return;
  }
  const rows = statRows.filter((r) => !rg.from || (new Date(r.updated_at) >= rg.from && new Date(r.updated_at) < rg.to));
  if (!rows.length) { body.replaceChildren(h('div', { class: 'hint' }, 'За этот период партий нет.')); return; }
  const me = user.name;
  const cards = statSummary(rows).map((g) => {
    const lead = g.w[0] > g.w[1] ? 'me' : g.w[1] > g.w[0] ? 'op' : '';
    const line = (t, a, b, hi = true) => h('tr', null, h('td', null, t),
      h('td', { class: hi && a > b ? 'win' : '' }, String(a)), h('td', { class: hi && b > a ? 'win' : '' }, String(b)));
    const avg = (x) => (g.rounds ? (x / g.rounds).toFixed(1).replace('.', ',') : '—');
    return h('div', { class: 'stat-card' },
      h('div', { class: 'stat-title' }, `${me} — ${g.name || 'соперник'}`),
      h('div', { class: 'stat-big' },
        h('span', { class: lead === 'me' ? 'win' : '' }, String(g.w[0])), ' : ', h('span', { class: lead === 'op' ? 'win' : '' }, String(g.w[1]))),
      h('div', { class: 'stat-sub' }, `Победы в матчах · сыграно матчей: ${g.played}` + (g.draw ? `, ничьих: ${g.draw}` : '')),
      g.played ? h('div', { class: 'stat-hl' },
        h('div', { class: 'hl-lead' }, g.w[0] === g.w[1] ? 'Пока поровну' : `${g.w[0] > g.w[1] ? me : g.name} впереди на ${Math.abs(g.w[0] - g.w[1])} ${plural(Math.abs(g.w[0] - g.w[1]), 'победу', 'победы', 'побед')}`),
        h('div', { class: 'hl-grid' },
          h('div', { class: 'hl' }, h('b', null, String(g.w[0])), h('span', null, plural(g.w[0], 'победа', 'победы', 'побед'))),
          h('div', { class: 'hl' }, h('b', null, String(g.w[1])), h('span', null, plural(g.w[1], 'поражение', 'поражения', 'поражений'))),
          h('div', { class: 'hl' }, h('b', null, String(g.draw)), h('span', null, plural(g.draw, 'ничья', 'ничьи', 'ничьих'))),
          h('div', { class: 'hl' }, h('b', null, g.played ? Math.round(100 * g.w[0] / g.played) + '%' : '—'), h('span', null, 'твоих побед'))),
        h('table', { class: 'score-table stat-table' },
          h('thead', null, h('tr', null, h('th', null, 'Рекорды'), h('th', null, me), h('th', null, g.name || ''))),
          h('tbody', null,
            line('Лучший счёт за матч', g.bestMatch[0] ?? 0, g.bestMatch[1] ?? 0),
            h('tr', null, h('td', null, 'Самый большой отрыв в матче'),
              ...[0, 1].map((i) => h('td', { class: g.bigWin[i] > g.bigWin[1 - i] ? 'win' : '' }, g.bigWin[i] ? h('span', null, '+' + g.bigWin[i], h('br'), h('small', { class: 'muted' }, g.bigWinScore[i])) : '—'))))),
        g.skR ? h('table', { class: 'score-table stat-table' },
          h('thead', null, h('tr', null, h('th', null, 'Мастерство'), h('th', null, me), h('th', null, g.name || ''))),
          h('tbody', null,
            h('tr', null, h('td', null, 'Против ожиданий, в среднем за раунд'), ...[0, 1].map((i) => h('td', { class: g.sk[i] > g.sk[1 - i] ? 'win' : '' }, signed(Math.round(g.sk[i] / g.skR))))),
            line('Вытащил раунд при шансах ниже 40%', g.upset[0], g.upset[1]),
            h('tr', null, h('td', null, 'Разобрано раундов'), h('td', { colspan: 2 }, String(g.skR))))) : null,
        g.streakN >= 2 && g.streak !== 'd' ? h('div', { class: 'hl-streak' }, `🔥 ${g.streak === 'w' ? me : g.name} выигрывает ${g.streakN} ${plural(g.streakN, 'матч', 'матча', 'матчей')} подряд`) : null) : null,
      h('table', { class: 'score-table stat-table' },
        h('thead', null, h('tr', null, h('th', null, ''), h('th', null, me), h('th', null, g.name || ''))),
        h('tbody', null,
          line('Выиграно раундов', g.rw[0], g.rw[1]),
          line('Очков всего', g.pts[0], g.pts[1]),
          h('tr', null, h('td', null, 'В среднем за раунд'), h('td', null, avg(g.pts[0])), h('td', null, avg(g.pts[1]))),
          line('Лучший раунд', g.best[0] ?? 0, g.best[1] ?? 0),
          h('tr', null, h('td', null, 'Сыграно раундов'), h('td', { colspan: 2 }, String(g.rounds))))));
  });
  const list = rows.slice(0, 40).map((r) => {
    const mine = r.p1 === user.id ? 0 : 1;
    const a = mine === 0 ? r.score1 : r.score2, b = mine === 0 ? r.score2 : r.score1;
    const opp = mine === 0 ? r.p2_name : r.p1_name;
    const res = !r.finished ? 'не доигран' : a > b ? '🏆 победа' : a < b ? 'поражение' : 'ничья';
    return h('div', { class: 'match-row' + (r.finished && a > b ? ' won' : ''), onclick: () => { statOpen = r; renderStats(); } },
      h('div', { class: 'mr-main' }, h('b', null, `${a} : ${b}`), ' ', `против ${opp}`),
      h('div', { class: 'mr-sub' }, `${fmtDay(r.updated_at)} · ${res}` + (r.finished ? '' : ` (${(r.rounds || []).length} из 3)`)));
  });
  body.replaceChildren(...cards, h('h3', null, 'Матчи'), h('div', { class: 'match-list' }, ...list), statOpen ? matchModal(statOpen) : null);
}

// Прошедший матч: счёт по раундам, итоговые столы (если запомнены) и разбор
let statOpen = null;
function tableView(exp, me, myName, oppName) {
  const op = 1 - me;
  const cards = (col) => col.length ? col.map((c) => (isWager(c) ? '🤝' : String(cardValue(c)))).join(' ') : '—';
  const sc = [scorePlayer(exp[me]), scorePlayer(exp[op])];
  return h('table', { class: 'score-table past-table' },
    h('thead', null, h('tr', null, h('th', null, ''), h('th', null, myName), h('th', null, oppName))),
    h('tbody', null,
      ...ROUTES.map((r, i) => h('tr', null,
        h('td', { style: `color:${r.key === 'peaks' ? '#6d7f8e' : r.color}` }, r.icon),
        h('td', null, h('div', { class: 'pc' }, cards(exp[me][i])), h('small', { class: 'muted' }, formula(sc[0].cols[i]))),
        h('td', null, h('div', { class: 'pc' }, cards(exp[op][i])), h('small', { class: 'muted' }, formula(sc[1].cols[i]))))),
      h('tr', { class: 'sum' }, h('td', null, 'Итог'), h('td', null, fmtScore(sc[0].total)), h('td', null, fmtScore(sc[1].total)))));
}
function matchModal(r) {
  const me = r.p1 === user.id ? 0 : 1;
  const myName = user.name, oppName = (me === 0 ? r.p2_name : r.p1_name) || 'соперник';
  const a = me === 0 ? r.score1 : r.score2, b = me === 0 ? r.score2 : r.score1;
  const close = () => { statOpen = null; renderStats(); };
  const tables = r.tables || {};
  return h('div', { class: 'modal-bg', onclick: (e) => { if (e.target === e.currentTarget) close(); } }, h('div', { class: 'modal' },
    h('h2', null, `${myName} ${a} : ${b} ${oppName}`),
    h('div', { class: 'stat-sub' }, fmtDay(r.updated_at) + (r.finished ? '' : ' · не доигран')),
    h('table', { class: 'score-table hist' },
      h('tbody', null,
        ...(r.rounds || []).map((x, i) => h('tr', null, h('td', null, `Раунд ${i + 1}`), h('td', null, fmtScore(x[me])), h('td', null, fmtScore(x[1 - me])))),
        h('tr', { class: 'sum' }, h('td', null, 'Всего'), h('td', null, String(a)), h('td', null, String(b))))),
    ...(r.rounds || []).map((x, i) => tables[i + 1]
      ? h('details', { class: 'past-round' }, h('summary', null, `Стол в конце раунда ${i + 1}`), tableView(tables[i + 1], me, myName, oppName))
      : null),
    Object.keys(tables).length ? null : h('div', { class: 'hint' }, 'Итоговые столы запоминаются с матчей, сыгранных после этого обновления.'),
    r.analysis ? analysisView(r.analysis, me, myName, oppName) : (r.finished ? h('div', { class: 'hint' }, 'Разбора для этого матча нет.') : null),
    h('div', { class: 'modal-actions' }, h('button', { class: 'btn primary', onclick: close }, 'Закрыть'))));
}

function gameItem(g) {
  const s = seatOf(g);
  const opp = s === 0 ? g.guest_name : g.host_name;
  const st = g.state;
  let status = '';
  let cls = '';
  if (!g.guest) status = `Ждём соперника · код ${g.code}`;
  else if (st.phase === 'play') { status = st.turn === s ? 'Ваш ход' : 'Ход соперника'; cls = st.turn === s ? 'mine' : ''; }
  else if (st.phase === 'roundEnd') status = `Раунд ${st.round} окончен`;
  else if (st.phase === 'matchEnd') status = 'Матч окончен';
  else status = 'Начинаем…';
  const score = st.totals ? `${st.totals[s]} : ${st.totals[1 - s]}` : '';
  let armed = false;
  const del = h('button', { class: 'del', title: 'Удалить партию', onclick: async (e) => {
    e.stopPropagation();
    if (!armed) { armed = true; del.textContent = 'Удалить?'; del.classList.add('armed'); setTimeout(() => { armed = false; del.textContent = '✕'; del.classList.remove('armed'); }, 3000); return; }
    try { await api.deleteGame(g.id); renderHome(); } catch (ex) { toast(ex.message); }
  } }, '✕');
  return h('div', { class: 'game-item ' + cls, onclick: () => { location.hash = '#/game/' + g.id; } },
    h('div', { class: 'gi-main' },
      h('div', { class: 'gi-opp' }, opp ? 'против ' + opp : 'Новая комната'),
      h('div', { class: 'gi-status' }, status),
    ),
    h('div', { class: 'gi-score' }, score),
    del,
  );
}

function botItem(g) {
  const st = g.state;
  const status = st.phase === 'play' ? (st.turn === 0 ? 'Ваш ход' : 'Ход бота') : st.phase === 'matchEnd' ? 'Матч окончен' : `Раунд ${st.round} окончен`;
  let armed = false;
  const del = h('button', { class: 'del', title: 'Удалить партию', onclick: (e) => {
    e.stopPropagation();
    if (!armed) { armed = true; del.textContent = 'Удалить?'; del.classList.add('armed'); setTimeout(() => { armed = false; del.textContent = '✕'; del.classList.remove('armed'); }, 3000); return; }
    localStorage.removeItem(botKey()); renderHome();
  } }, '✕');
  return h('div', { class: 'game-item' + (st.phase === 'play' && st.turn === 0 ? ' mine' : ''), onclick: () => { location.hash = '#/bot'; } },
    h('div', { class: 'gi-main' }, h('div', { class: 'gi-opp' }, 'против бота ' + BOT_NAME), h('div', { class: 'gi-status' }, `${status} · раунд ${st.round}/${ROUNDS}`)),
    h('div', { class: 'gi-score' }, `${st.totals[0]} : ${st.totals[1]}`),
    del);
}

async function createGame() {
  try {
    const g = await api.createGame(user.name, { phase: 'lobby' });
    location.hash = '#/game/' + g.id;
  } catch (ex) { toast(ex.message); }
}

// ---------- Игра с ботом (идёт целиком в браузере, без сервера) ----------
const BOT_NAME = 'Следопыт 🤖';
let botTimer = null;
const botKey = () => 'botGame:' + user.id;
function loadBotGame() { try { return JSON.parse(localStorage.getItem(botKey()) || 'null'); } catch { return null; } }
function saveBotGame(g) { try { localStorage.setItem(botKey(), JSON.stringify(g)); } catch { /* место кончилось */ } }
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => (Math.random() * 16 | 0).toString(16)));
// Статистика: после каждого раунда итоги матча уходят в таблицу результатов (повтор безопасен)
const recorded = new Set();
function recordResult(g) {
  if (!g || !g.state || !api.recordMatch) return;
  const st = g.state, rs = st.roundScores || [];
  if (!rs.length || (st.phase !== 'roundEnd' && st.phase !== 'matchEnd')) return;
  const key = `${g.bot ? g.logId : g.id}:${st.matchNo || 1}:${rs.length}`;
  if (recorded.has(key)) return;
  recorded.add(key);
  const p = g.bot
    ? api.recordBotMatch(g.logId, st.matchNo || 1, user.name, rs, st.phase === 'matchEnd')
    : api.recordMatch(g.id);
  // итоговый стол раунда — чтобы потом посмотреть его из статистики
  p.then(() => api.saveTable && api.saveTable(g.bot ? g.logId : g.id, st.matchNo || 1, rs.length, st.exp)).catch(() => recorded.delete(key));
}

// Копия партии с ботом уходит на сервер, чтобы потом разобрать ходы
let botLogTimer = null;
function logBotGame(g, now) {
  if (!g || !g.bot || !api.saveBotLog) return;
  clearTimeout(botLogTimer);
  const send = () => { api.saveBotLog(g.logId, user.name, g.state).catch(() => {}); };
  if (now) send(); else botLogTimer = setTimeout(send, 4000);
}

// Системная кнопка «Назад» в партии: сначала закрывает открытое окно, потом спрашивает о выходе
function guardBack() { if (!(history.state && history.state.guard)) history.pushState({ guard: 1 }, '', location.href); }
window.addEventListener('popstate', () => {
  if (!game || !/^#\/(game|bot)/.test(location.hash)) return;
  if (chat.open) chat.hide();
  else if (viewCol) viewCol = null;
  else if (modal === 'leave') modal = null;
  else if (modal) modal = null;
  else modal = 'leave';
  guardBack();
  render();
});

function openBotGame(fresh) {
  stopGame();
  let g = fresh ? null : loadBotGame();
  if (!g) {
    g = { id: 'bot', bot: true, code: '', host: user.id, guest: 'bot', host_name: user.name, guest_name: BOT_NAME, state: newMatch(null), version: 0, logId: uuid() };
    saveBotGame(g);
  }
  if (!g.logId) { g.logId = uuid(); saveBotGame(g); }
  logBotGame(g, true);
  recordResult(g);
  game = g; seat = 0;
  syncTurnClock();
  render();
  guardBack();
  scheduleBot();
}

// Бот думает как человек: пауза перед ходом и перед добором
function scheduleBot() {
  clearTimeout(botTimer);
  if (!game || !game.bot) return;
  const st = game.state;
  if (st.phase !== 'play' || st.turn !== 1) return;
  const delay = st.step === 'play' ? 900 + Math.random() * 900 : 600 + Math.random() * 600;
  const g0 = game, t0 = Date.now();
  botTimer = setTimeout(async () => {
    if (!game || game !== g0 || !game.bot || game.state.turn !== 1 || game.state.phase !== 'play') return;
    try {
      const st0 = game.state;
      // Бот думает: просчитывает раунд вперёд (только по тому, что видно ему самому)
      const a = st0.step === 'play' ? await thinkAction(st0, 1, { ms: 1500 }) : botAction(st0, 1);
      if (!game || game !== g0 || game.state !== st0) return;
      const ns = applyAction(st0, 1, a);
      commit(ns);
    } catch (ex) { console.error(ex); }
  }, Math.max(0, delay - 700));
}

// ---------- Игра ----------
function seatOf(g) { return g.bot ? 0 : g.host === user.id ? 0 : 1; }

function stopGame() {
  clearTimeout(botTimer);
  radio.stop();
  viewCol = null;
  if (unsub) { unsub(); unsub = null; }
  clearInterval(pollTimer); pollTimer = null;
  game = null; selected = null; unread = 0; turnKey = null; typingUntil = 0; chat.setTyping(null);
  chat.hide(); chat.reset();
  document.title = 'Следы древних';
}

async function openGame(id) {
  if (game && game.id === id) { render(); return; }
  stopGame();
  mount(h('div', { class: 'screen center' }, h('div', { class: 'hint' }, 'Загрузка партии…')));
  try {
    const g = await api.getGame(id);
    if (!g) { toast('Партия не найдена'); location.hash = '#/'; return; }
    setGame(g);
    guardBack();
    logOk = false;
    if (api.appendLog) api.appendLog(id, [], []).then(() => { logOk = true; }).catch(() => {});
    unsub = api.subscribe(id, (row) => setGame(row), onMessage, onTyping, (p) => radio.signal(p));
    const sub = unsub;
    radio.init(user.id, sub.signal, (kind, text) => {
      if (kind === 'error') toast(text);
      if (kind === 'me' && radio.talking) sfx.radio(true);
      if (kind === 'me' && !radio.talking) sfx.radio(false);
      if (game) render();
    }, () => api.turnServers && api.turnServers());
    chat.init(user.id,
      (text, replyTo) => api.sendMessage(g.id, user.name, text, replyTo).then((m) => { sfx.sent(); chat.add(m); }),
      (id2, emoji) => api.toggleReaction(id2, emoji),
      () => sub.typing && sub.typing(user.id),
      (blob, sec, replyTo) => api.sendVoice(g.id, user.name, blob, sec, replyTo).then((m) => { sfx.sent(); chat.add(m); }),
      (path) => api.voiceUrl(path));
    chat.reset();
    loadMessages(false);
    pollTimer = setInterval(refresh, 8000);
  } catch (ex) { toast(ex.message); location.hash = '#/'; }
}

async function refresh() {
  if (!game || busy || game.bot) return;
  try { const g = await api.getGame(game.id); if (g) setGame(g); } catch { /* тихо */ }
  loadMessages(true);
}

function setGame(row) {
  if (!row) return;
  if (game && row.id === game.id && row.version < game.version) return;
  const prevTurn = game && game.state && game.state.turn;
  const changed = !game || row.version !== game.version || row.guest !== game.guest;
  const prevRow = game && game.id === row.id ? game : null;
  game = row;
  seat = seatOf(row);
  if (prevRow) react(prevRow.state, row.state, prevRow.guest, row.guest);
  syncTurnClock();
  if (changed && !busy) selected = null;
  // Хост запускает матч, когда пришёл соперник
  if (row.guest && row.state.phase === 'lobby' && seat === 0) {
    commit(newMatch(null));
  }
  const st = row.state;
  recordResult(row);
  const myTurn = st.phase === 'play' && st.turn === seat;
  document.title = (myTurn ? '● Ваш ход · ' : '') + 'Следы древних';
  if (myTurn && prevTurn !== undefined && prevTurn !== seat && navigator.vibrate) { try { navigator.vibrate(60); } catch {} }
  render();
}

let logOk = false;   // закрытый журнал ходов доступен (SQL выполнен)
async function commit(newState) {
  if (game && game.bot) {
    const prev = game;
    game = { ...game, state: newState, version: game.version + 1 };
    saveBotGame(game);
    logBotGame(game, newState.phase !== 'play');
    recordResult(game);
    react(prev.state, newState, prev.guest, prev.guest);
    syncTurnClock();
    const myTurn = newState.phase === 'play' && newState.turn === seat;
    document.title = (myTurn ? '● Ваш ход · ' : '') + 'Следы древних';
    render();
    scheduleBot();
    return;
  }
  if (busy) return;
  busy = true;
  const prev = game;
  // оптимистично
  game = { ...game, state: newState };
  react(prev.state, newState, prev.guest, prev.guest);
  syncTurnClock();
  render();
  try {
    // Журнал ходов уходит в закрытую таблицу, а из общей партии убирается, чтобы его не видел никто из игроков
    const hist = newState.hist || [], deals = newState.deals || [];
    const toSave = logOk && (hist.length || deals.length) ? { ...newState, hist: [], deals: [] } : newState;
    const row = await api.saveState(prev.id, toSave, prev.version);
    if (toSave !== newState) api.appendLog(prev.id, hist, deals).catch(() => {});
    busy = false;
    setGame(row);
  } catch (ex) {
    busy = false;
    game = prev;
    if (ex.conflict) { toast('Состояние обновилось, обновляю…'); await refresh(); }
    else { toast(ex.message); render(); }
  }
}

function act(action) {
  try {
    const ns = applyAction(game.state, seat, action);
    selected = null;
    sfx.card();
    commit(ns);
  } catch (ex) { toast(ex.message); }
}

function renderGame() {
  const g = game;
  const st = g.state;
  const oppName = (seat === 0 ? g.guest_name : g.host_name) || 'Соперник';
  const myName = (seat === 0 ? g.host_name : g.guest_name) || user.name;

  const back = h('button', { class: 'icon-btn', onclick: () => { modal = 'leave'; render(); }, title: 'В главное меню' }, '←');

  if (!g.guest || st.phase === 'lobby') {
    const link = location.href.split('#')[0] + '#/join/' + g.code;
    return mount(h('div', { class: 'screen' },
      h('header', { class: 'topbar' }, back, h('div', { class: 'brand' }, 'Комната')),
      h('div', { class: 'panel center-text' },
        h('div', { class: 'small' }, 'Код комнаты'),
        h('div', { class: 'big-code' }, g.code),
        h('p', null, g.guest ? 'Соперник подключился, начинаем…' : 'Отправьте другу ссылку или код. Игра начнётся, как только он войдёт.'),
        h('div', { class: 'link-box' }, link),
        h('button', { class: 'btn primary', onclick: () => share(link) }, navigator.share ? 'Поделиться ссылкой' : 'Скопировать ссылку'),
      ),
      flash ? h('div', { class: 'toast' }, flash) : null,
      modal === 'leave' ? leaveModal() : null,
    ));
  }

  const myTurn = st.phase === 'play' && st.turn === seat;
  // Напоминание взять карту, если игрок задумался после хода
  let showNudge = false;
  if (myTurn && st.step === 'draw' && !busy) {
    const key = g.id + ':' + g.version;
    if (nudgeKey !== key) { nudgeKey = key; nudgeAt = Date.now() + 6000; nudgeRang = false; setTimeout(() => render(), 6050); }
    showNudge = Date.now() >= nudgeAt;
    if (showNudge && !nudgeRang) { nudgeRang = true; sfx.turn(); }
  }
  const myScore = scorePlayer(st.exp[seat]);
  const oppScore = scorePlayer(st.exp[1 - seat]);
  const fresh = st.last && st.last.seat !== seat ? st.last.card : null;

  // Подсказка
  let hint = '';
  if (st.phase === 'play') {
    if (!myTurn) hint = busy ? 'Сохраняю ход…' : `Ход: ${oppName}…`;
    else if (st.step === 'play') hint = selected === null ? 'Твой ход: выбери карту в руке' : 'Выложи карту в свой ряд или сбрось её';
    else hint = 'Теперь возьми карту: из колоды или сверху любой стопки';
  }
  let lastLine = '';
  if (st.last && st.last.seat !== seat && st.phase === 'play') {
    const c = st.last.card;
    const r = ROUTES[cardRoute(c)];
    const what = `${isWager(c) ? 'рукопожатие 🤝' : cardValue(c)} ${r.icon}`;
    const from = st.last.drawFrom === undefined ? '' : st.last.drawFrom === 'deck' ? ', взял из колоды' : `, взял из сброса ${ROUTES[st.last.drawFrom].icon}`;
    lastLine = `${oppName} ${st.last.type === 'play' ? 'выложил' : 'сбросил'} ${what}${from}`;
  }

  // Экспедиции
  const expRow = (s, mine) => h('div', { class: 'exp-row ' + (mine ? 'mine' : 'opp') },
    ROUTES.map((r, i) => {
      const col = st.exp[s][i];
      const sc = scoreColumn(col);
      const target = mine && myTurn && st.step === 'play' && selected !== null && cardRoute(selected) === i && canPlayToExp(col, selected);
      const n = Math.max(col.length - 1, 1);
      const label = h('div', { class: 'col-label ' + (sc.total > 0 ? 'pos' : sc.total < 0 ? 'neg' : ''), title: formula(sc) },
        sc.started ? fmtScore(sc.total) + (sc.mult > 1 ? ` ×${sc.mult}` : '') : r.icon);
      const stack = h('div', { class: 'stack' },
        col.length
          ? col.map((c, k) => cardEl(c, { size: 'col', fresh: c === fresh, flip: !mine, style: `--i:${k};--n:${n}` }))
          : h('div', { class: 'slot' }));
      return h('div', {
        class: 'exp-col r-' + i + (target ? ' target' : ''),
        onclick: target ? () => act({ type: 'play', card: selected }) : col.length ? () => { viewCol = { s, c: i }; render(); } : null,
      }, mine ? [label, stack] : [stack, label]);
    }));

  // Сброс и колода
  const canDraw = myTurn && st.step === 'draw';
  const board = h('div', { class: 'board' },
    ROUTES.map((r, i) => {
      const pile = st.discard[i];
      const top = pile[pile.length - 1];
      const drawTarget = canDraw && pile.length && st.justDiscarded !== i;
      const discTarget = myTurn && st.step === 'play' && selected !== null && cardRoute(selected) === i;
      return h('div', {
        class: 'pile r-' + i + (drawTarget || discTarget ? ' target' : ''),
        onclick: drawTarget ? () => act({ type: 'draw', from: i }) : discTarget ? () => act({ type: 'discard', card: selected }) : null,
        title: `Сброс: ${r.name}`,
      },
      top !== undefined ? cardEl(top, { size: 'mid', fresh: top === fresh }) : h('div', { class: 'slot mid r-' + i }, r.icon),
      pile.length > 1 ? h('div', { class: 'pile-count' }, pile.length) : null,
      );
    }),
  );
  const deck = h('div', { class: 'deck' + (canDraw ? ' target' : ''), onclick: canDraw ? () => act({ type: 'draw', from: 'deck' }) : null, title: 'Колода' },
    h('div', { class: 'deck-back' }, h('span', null, '🧭')),
    h('div', { class: 'deck-count' }, st.deck.length),
  );

  // Рука
  const hand = h('div', { class: 'hand' + (myTurn && st.step === 'play' ? ' active' : '') },
    st.hands[seat].map((c) => cardEl(c, {
      size: 'big', selected: c === selected, fresh: c === justDrew && selected === null,
      onclick: myTurn && st.step === 'play' && !busy ? () => { selected = selected === c ? null : c; render(); } : null,
    })));

  // Кнопки действия
  let actions = null;
  if (myTurn && st.step === 'play' && selected !== null) {
    const r = cardRoute(selected);
    const col = st.exp[seat][r];
    const ok = canPlayToExp(col, selected);
    const before = scoreColumn(col).total;
    const after = scoreColumn([...col, selected]).total;
    actions = h('div', { class: 'actions' },
      h('button', { class: 'btn primary', disabled: !ok, onclick: () => act({ type: 'play', card: selected }) },
        ok ? `Выложить: ${col.length ? fmtScore(before) : '0'} → ${fmtScore(after)}` : (isWager(selected) ? 'Рукопожатие уже нельзя' : 'Нужна карта больше')),
      h('button', { class: 'btn', onclick: () => act({ type: 'discard', card: selected }) }, 'Сбросить'),
    );
  }

  const roundLive = (n) => h('span', { class: 'live ' + (n > 0 ? 'pos' : n < 0 ? 'neg' : '') }, fmtScore(n));

  mount(h('div', { class: 'screen game' },
    h('header', { class: 'topbar game-top' },
      h('div', { class: 'top-left' }, back, g.bot ? null : radioBtn()),
      h('div', { class: 'round' }, `Раунд ${st.round}/${ROUNDS}`),
      h('div', { class: 'top-btns' },
        g.bot ? null : h('button', { class: 'icon-btn chat-btn', onclick: () => { unread = 0; chat.show(); render(); }, title: 'Чат' }, '💬',
          unread ? h('span', { class: 'badge' }, String(unread)) : null,
          Date.now() < typingUntil && !chat.open ? h('span', { class: 'typing-dots' }, h('i'), h('i'), h('i')) : null),
        h('button', { class: 'icon-btn', onclick: () => { setMuted(!isMuted()); if (!isMuted()) sfx.turn(); render(); }, title: isMuted() ? 'Включить звук' : 'Выключить звук' }, isMuted() ? '🔕' : '🔔'),
        h('button', { class: 'icon-btn', onclick: () => { modal = 'rules'; render(); }, title: 'Правила' }, '?')),
    ),
    (() => {
      const a = st.totals[seat], b = st.totals[1 - seat];
      const lead = a > b ? 'me' : b > a ? 'opp' : '';
      return h('div', { class: 'match-score' },
        h('span', { class: 'ms-label' }, 'Счёт матча'),
        h('span', { class: 'ms-name' + (lead === 'me' ? ' lead' : '') }, (lead === 'me' ? '👑 ' : '') + myName),
        h('span', { class: 'ms-num' + (lead === 'me' ? ' lead' : '') }, String(a)),
        h('span', { class: 'ms-sep' }, ':'),
        h('span', { class: 'ms-num' + (lead === 'opp' ? ' lead' : '') }, String(b)),
        h('span', { class: 'ms-name' + (lead === 'opp' ? ' lead' : '') }, oppName + (lead === 'opp' ? ' 👑' : '')),
      );
    })(),
    h('div', { class: 'player-bar opp' + (!myTurn && st.phase === 'play' ? ' turn' : '') },
      h('span', { class: 'pname' }, oppName),
      !myTurn && st.phase === 'play' ? h('span', { class: 'turn-timer' + (elapsedSec() >= TICK_AFTER ? ' late' : '') }, '⏱ ' + fmtClock(elapsedSec())) : null,
      h('span', { class: 'ptotal' }, 'раунд'), roundLive(oppScore.total)),
    h('div', { class: 'table' },
      expRow(1 - seat, false),
      board,
      expRow(seat, true),
    ),
    h('div', { class: 'player-bar me' + (myTurn ? ' turn' : '') },
      h('span', { class: 'pname' }, myName + ' (вы)'),
      myTurn ? h('span', { class: 'turn-timer' + (elapsedSec() >= TICK_AFTER ? ' late' : '') }, '⏱ ' + fmtClock(elapsedSec())) : null,
      h('span', { class: 'ptotal' }, 'раунд'), roundLive(myScore.total)),
    h('div', { class: 'turn-bar' }, deck,
      actions || h('div', { class: 'hint-bar' + (myTurn ? ' mine' : '') }, hint, lastLine ? h('div', { class: 'last' }, lastLine) : null)),
    hand,
    flash ? h('div', { class: 'toast' }, flash) : null,
    Date.now() < bannerUntil ? h('div', { class: 'turn-banner' }, 'Твой ход!') : null,
    !g.bot && (radio.talking || radio.peerTalking) ? h('div', { class: 'radio-live' + (radio.talking ? ' me' : '') },
      h('span', { class: 'rl-icon' }, radio.talking ? '🎙' : '🔊'),
      radio.talking ? (radio.status === 'ok' ? 'Рация включена: тебя слышно' : radio.status === 'relay' ? 'Рация включена: тебя слышно (через сервер)' : radio.status === 'fail' ? 'Нет связи с другом' : 'Подключаю рацию…') : `${oppName}: рация включена`) : null,
    showNudge ? h('div', { class: 'nudge' }, 'Возьми карту: из колоды или сверху стопки на столе') : null,
    (st.phase === 'roundEnd' || st.phase === 'matchEnd') && dismissedEnd !== g.version ? endModal(st, myName, oppName) : null,
    (st.phase === 'roundEnd' || st.phase === 'matchEnd') && dismissedEnd === g.version
      ? h('button', { class: 'btn primary float', onclick: () => { dismissedEnd = null; render(); } }, 'Итоги раунда') : null,
    modal === 'rules' ? rulesModal() : null,
    modal === 'leave' ? leaveModal() : null,
    viewCol ? colModal(st, viewCol, viewCol.s === seat ? 'Ваша' : oppName) : null,
  ));
}

// Все карты одной экспедиции в ряд
function colModal(st, v, whose) {
  const r = ROUTES[v.c];
  const col = st.exp[v.s][v.c];
  const sc = scoreColumn(col);
  const close = () => { viewCol = null; render(); };
  return h('div', { class: 'modal-bg', onclick: (e) => { if (e.target === e.currentTarget) close(); } }, h('div', { class: 'modal col-view' },
    h('h2', null, `${r.icon} ${r.name}`),
    h('div', { class: 'small' }, `${v.s === seat ? 'Ваша экспедиция' : 'Экспедиция: ' + whose} · карт: ${col.length}`),
    h('div', { class: 'col-row' }, col.map((c) => cardEl(c, { size: 'big' }))),
    h('div', { class: 'col-formula' }, 'Сейчас: ', formula(sc)),
    h('button', { class: 'btn primary', onclick: close }, 'Закрыть'),
  ));
}

function endModal(st, myName, oppName) {
  const me = scorePlayer(st.exp[seat]);
  const op = scorePlayer(st.exp[1 - seat]);
  const rows = ROUTES.map((r, i) => h('tr', null,
    h('td', { style: `color:${r.key === 'peaks' ? '#6d7f8e' : r.color}` }, r.icon + ' ' + r.name),
    h('td', { class: 'f' }, formula(me.cols[i])),
    h('td', { class: 'f' }, formula(op.cols[i])),
  ));
  const isEnd = st.phase === 'matchEnd';
  const t = st.totals;
  let verdict = '';
  if (isEnd) verdict = t[seat] > t[1 - seat] ? '🏆 Вы победили!' : t[seat] < t[1 - seat] ? `Победил ${oppName}` : 'Ничья!';
  const history = (st.roundScores || []).map((rs, i) => h('tr', null, h('td', null, `Раунд ${i + 1}`), h('td', null, fmtScore(rs[seat])), h('td', null, fmtScore(rs[1 - seat]))));
  return h('div', { class: 'modal-bg' }, h('div', { class: 'modal' },
    h('h2', null, isEnd ? 'Матч окончен' : `Раунд ${st.round} окончен`),
    verdict ? h('div', { class: 'verdict' }, verdict) : null,
    h('table', { class: 'score-table' },
      h('thead', null, h('tr', null, h('th', null, ''), h('th', null, myName), h('th', null, oppName))),
      h('tbody', null, rows,
        h('tr', { class: 'sum' }, h('td', null, 'Итог раунда'), h('td', null, fmtScore(me.total)), h('td', null, fmtScore(op.total))),
      )),
    h('table', { class: 'score-table hist' },
      h('tbody', null, history,
        h('tr', { class: 'sum' }, h('td', null, 'Всего'), h('td', null, String(t[seat])), h('td', null, String(t[1 - seat]))))),
    isEnd ? analysisBlock(st, myName, oppName) : null,
    h('div', { class: 'modal-actions' },
      h('button', { class: 'btn', onclick: () => { dismissedEnd = game.version; render(); } }, 'Посмотреть стол'),
      isEnd
        ? h('button', { class: 'btn primary', onclick: () => commit(newMatch(st)) }, 'Новый матч')
        : h('button', { class: 'btn primary', onclick: () => commit(nextRound(st)) }, 'Следующий раунд'),
    ),
  ));
}

// ---------- Разбор матча: шансы и мастерство (только после 3 раундов) ----------
const anCache = new Map();   // ключ матча → { status, progress, data }
function anKey(g, st) { return `${g.bot ? g.logId : g.id}:${st.matchNo || 1}`; }
function loadAn(k) { try { return JSON.parse(localStorage.getItem('an:' + k) || 'null'); } catch { return null; } }
async function runAnalysis(g, st, k) {
  const e = { status: 'work', progress: 0, data: null };
  anCache.set(k, e);
  try {
    let deals = matchDeals(st);
    if (!deals && !g.bot && api.matchDeals) deals = await api.matchDeals(g.id).catch(() => null);
    if (!deals && api.listResults) {
      // раздачи уже не достать — может, разбор успел сохранить соперник
      const rows = await api.listResults().catch(() => []);
      const r = rows.find((x) => x.game_key === k.split(':')[0] && x.match_no === (st.matchNo || 1) && x.analysis);
      if (r) { e.data = r.analysis; e.status = 'ok'; render(); return; }
    }
    if (!deals) { e.status = 'none'; render(); return; }
    let last = 0;
    const data = await analyzeMatch(st, deals, k, (p) => { e.progress = p; if (p - last > 0.08 || p === 1) { last = p; const el = document.querySelector('.an-progress i'); if (el) el.style.width = Math.round(p * 100) + '%'; } });
    if (!data) { e.status = 'none'; render(); return; }
    e.data = data; e.status = 'ok';
    try { localStorage.setItem('an:' + k, JSON.stringify(data)); } catch {}
    if (api.saveAnalysis) {
      // итог матча мог ещё не дойти до таблицы — сначала записываем его, потом разбор
      const save = () => api.saveAnalysis(k.slice(0, k.lastIndexOf(':')), st.matchNo || 1, data);
      setTimeout(() => save().catch(() => {}), 2500);
    }
  } catch (ex) { console.warn(ex); e.status = 'none'; }
  render();
}
function pct(a) { return a + '%'; }
function signed(n) { return n > 0 ? '+' + n : n < 0 ? '−' + Math.abs(n) : '0'; }
function analysisBlock(st, myName, oppName) {
  const g = game; if (!g) return null;
  const k = anKey(g, st);
  let e = anCache.get(k);
  if (!e) { const saved = loadAn(k); if (saved) anCache.set(k, e = { status: 'ok', data: saved }); else { runAnalysis(g, st, k); e = anCache.get(k); } }
  const box = (...kids) => h('div', { class: 'an' }, h('h3', null, '📈 Разбор матча'), ...kids);
  if (e.status === 'work') return box(h('div', { class: 'hint' }, 'Считаю шансы: разыгрываю каждую раздачу много раз…'), h('div', { class: 'an-progress' }, h('i', { style: `width:${Math.round((e.progress || 0) * 100)}%` })));
  if (e.status === 'none') return box(h('div', { class: 'hint' }, 'Для этого матча нет записи раздач, разбор не получится.'));
  return analysisView(e.data, seat, myName, oppName);
}
function analysisView(data, me, myName, oppName) {
  const box = (...kids) => h('div', { class: 'an' }, h('h3', null, '📈 Разбор матча'), ...kids);
  const op = 1 - me;
  const ch = (p0) => (me === 0 ? [p0, 100 - p0] : [100 - p0, p0]);
  let skill = [0, 0];
  const rounds = data.rounds.map((r, i) => {
    const rw = ch(r.chance), rs = ch(r.chanceStart), mw = ch(r.match);
    const act = [r.actual[me], r.actual[op]], exp = [r.expect[me], r.expect[op]], best = [r.best[me], r.best[op]];
    const d = [act[0] - exp[0], act[1] - exp[1]];
    skill = [skill[0] + d[0], skill[1] + d[1]];
    const row = (t, a, b, cls = '') => h('tr', { class: cls }, h('td', null, t), h('td', null, a), h('td', null, b));
    const hi = (x, y) => (x > y ? 'win' : '');
    return h('div', { class: 'an-round' },
      h('div', { class: 'an-head' }, `Раунд ${i + 1}`, h('b', null, `${act[0]} : ${act[1]}`)),
      h('table', { class: 'score-table an-table' },
        h('thead', null, h('tr', null, h('th', null, ''), h('th', null, myName), h('th', null, oppName))),
        h('tbody', null,
          h('tr', null, h('td', null, 'Шанс выиграть раунд по раздаче'), h('td', { class: hi(rw[0], rw[1]) }, pct(rw[0])), h('td', { class: hi(rw[1], rw[0]) }, pct(rw[1]))),
          row('…если смотреть только стартовую руку', pct(rs[0]), pct(rs[1]), 'sub'),
          h('tr', null, h('td', null, 'Шанс выиграть матч к этому раунду'), h('td', { class: hi(mw[0], mw[1]) }, pct(mw[0])), h('td', { class: hi(mw[1], mw[0]) }, pct(mw[1]))),
          row('Ожидалось набрать', String(exp[0]), String(exp[1]), 'sub'),
          row('Можно было набрать до', String(best[0]), String(best[1]), 'sub'),
          h('tr', null, h('td', null, 'Сыграли против ожиданий'), h('td', { class: d[0] > d[1] ? 'win' : '' }, signed(d[0])), h('td', { class: d[1] > d[0] ? 'win' : '' }, signed(d[1]))))));
  });
  const verdict = (n, d) => d >= 15 ? `${n} сыграл заметно лучше своих карт` : d <= -15 ? `${n} сыграл хуже, чем позволяли карты` : `${n} сыграл примерно по картам`;
  return box(
    h('div', { class: 'an-sum' },
      h('div', null, h('b', null, myName + ': '), signed(skill[0]), ' очков против ожиданий · ', verdict('', skill[0]).trim()),
      h('div', null, h('b', null, oppName + ': '), signed(skill[1]), ' очков против ожиданий · ', verdict('', skill[1]).trim())),
    ...rounds,
    h('div', { class: 'an-note' }, `Каждую раздачу ${data.n} раз разыграли два одинаковых по силе компьютерных игрока. «По раздаче» значит с теми картами, которые пришли на самом деле. «Стартовая рука» значит, что колода каждый раз перемешивалась. «Можно было набрать» — лучший результат в этих розыгрышах.`));
}

// Рация: нажал — микрофон включён (кнопка горит), нажал ещё раз — выключен.
const RADIO_SVG = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M8 1.5v5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><rect x="5" y="6" width="12" height="16.5" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><rect x="7.5" y="8.5" width="7" height="4.5" rx="1" fill="currentColor"/><circle cx="9" cy="16" r="1" fill="currentColor"/><circle cx="13" cy="16" r="1" fill="currentColor"/><circle cx="9" cy="19.3" r="1" fill="currentColor"/><circle cx="13" cy="19.3" r="1" fill="currentColor"/></svg>';
function radioBtn() {
  const on = radio.talking || radio.wanted();
  const b = h('button', {
    class: 'icon-btn radio-btn' + (on ? ' on' : '') + (radio.peerTalking ? ' peer' : ''),
    title: on ? 'Выключить рацию' : 'Включить рацию',
    onclick: () => { if (radio.talking || radio.wanted()) radio.release(); else radio.press(); render(); },
  });
  b.innerHTML = RADIO_SVG;
  return b;
}
// Свернул приложение — микрофон выключается
document.addEventListener('visibilitychange', () => { if (document.hidden) radio.release(); });

// Стрелка «назад» сначала спрашивает
function leaveModal() {
  const close = () => { modal = null; render(); };
  return h('div', { class: 'modal-bg', onclick: (e) => { if (e.target === e.currentTarget) close(); } }, h('div', { class: 'modal leave' },
    h('h2', null, 'Выйти в главное меню?'),
    h('div', { class: 'small' }, 'Партия сохранится, вернуться можно в любой момент из списка партий.'),
    h('div', { class: 'modal-actions' },
      h('button', { class: 'btn', onclick: close }, 'Остаться'),
      h('button', { class: 'btn primary', onclick: () => { modal = null; location.hash = '#/'; } }, 'Выйти в меню')),
  ));
}

function rulesModal() {
  const close = () => { modal = null; render(); };
  return h('div', { class: 'modal-bg', onclick: (e) => { if (e.target === e.currentTarget) close(); } }, h('div', { class: 'modal rules' },
    h('h2', null, 'Правила'),
    h('p', null, 'В колоде 60 карт пяти экспедиций: ', ROUTES.map((r) => r.icon + ' ' + r.name).join(', '), '. В каждой экспедиции карты 2–10 и три карты-рукопожатия 🤝 (ставка на экспедицию).'),
    h('p', null, 'У каждого 8 карт. Ход состоит из двух шагов:'),
    h('ol', null,
      h('li', null, 'Выложите карту в свою экспедицию её цвета или сбросьте её в стопку сброса этого цвета. В экспедиции карты идут строго по возрастанию (не обязательно подряд). Рукопожатия 🤝 можно класть только до первой числовой карты.'),
      h('li', null, 'Возьмите карту из колоды или верхнюю карту любой стопки сброса. Карту, которую вы только что сбросили, сразу забрать нельзя.'),
    ),
    h('p', null, 'Раунд заканчивается, когда взята последняя карта колоды. Следующий раунд начинает тот, кто набрал в прошлом раунде больше очков (при ничьей — тот, кто не начинал).'),
    h('h3', null, 'Подсчёт очков'),
    h('p', null, `Каждая начатая экспедиция стоит −${EXP_COST}. Сумма карт минус ${EXP_COST}, затем умножается: одно рукопожатие ×2, два ×3, три ×4. Если в экспедиции ${BONUS_LEN} или больше карт, добавляется +${BONUS} (бонус не умножается). Неначатые экспедиции дают 0.`),
    h('p', null, `Матч состоит из ${ROUNDS} раундов, очки суммируются. Игра считает очки сама: число под каждой экспедицией показывает, сколько она даст прямо сейчас.`),
    h('button', { class: 'btn primary', onclick: close }, 'Понятно'),
  ));
}

async function share(link) {
  try {
    if (navigator.share) { await navigator.share({ title: 'Следы древних', text: 'Сыграем в «Следы древних»?', url: link }); return; }
  } catch { return; }
  try { await navigator.clipboard.writeText(link); toast('Ссылка скопирована'); } catch { toast('Скопируйте ссылку вручную'); }
}

// ---------- Маршрутизация ----------
function render() {
  if (recovery) return renderNewPassword();
  if (!user) return renderAuth();
  if (game && (location.hash.startsWith('#/game/') || location.hash === '#/bot')) return renderGame();
  if (location.hash === '' || location.hash === '#/' || location.hash === '#') return renderHome();
}

async function route() {
  if (modal === 'leave') modal = null;
  if (recovery) return renderNewPassword();
  if (!user) { stopGame(); return renderAuth(); }
  const hash = location.hash;
  let m;
  if ((m = hash.match(/^#\/join\/([A-Za-z0-9]+)/))) {
    try { const g = await api.joinGame(m[1], user.name); location.replace('#/game/' + g.id); }
    catch (ex) { toast(ex.message); location.replace('#/'); }
    return;
  }
  if (hash === '#/stats') { stopGame(); return renderStats(); }
  if (hash === '#/bot') { if (game && game.bot) return render(); return openBotGame(false); }
  if ((m = hash.match(/^#\/game\/([\w-]+)/))) return openGame(m[1]);
  if (hash.includes('access_token') || hash.includes('error')) {
    history.replaceState(null, '', location.pathname + location.search);
  }
  renderHome();
}

window.addEventListener('hashchange', route);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

api.onAuth((event, u) => {
  if (event === 'PASSWORD_RECOVERY') { recovery = true; user = u; return renderNewPassword(); }
  const was = user && user.id;
  user = u;
  if ((u && u.id) !== was) route();
});

(async () => {
  user = await api.getUser();
  route();
})();

// Проверка новой версии сайта: показываем кнопку «Обновить», страницу сами не перезагружаем
const BUILD = typeof __BUILD__ !== 'undefined' ? __BUILD__ : 'dev';
let updateShown = false;
async function checkUpdate() {
  if (BUILD === 'dev' || updateShown) return;
  try {
    const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    const { v } = await r.json();
    if (v && v !== BUILD) {
      updateShown = true;
      const b = document.createElement('div');
      b.className = 'update-bar';
      const go = document.createElement('button'); go.type = 'button'; go.className = 'ub-go';
      go.textContent = 'Вышло обновление игры: нажми, чтобы обновить';
      go.addEventListener('click', () => location.reload());
      const x = document.createElement('button'); x.type = 'button'; x.className = 'ub-x'; x.title = 'Позже'; x.textContent = '✕';
      x.addEventListener('click', () => b.remove());   // обновится само при следующем запуске
      b.append(go, x);
      document.body.append(b);
    }
  } catch { /* нет сети */ }
}
setInterval(checkUpdate, 60000);

// Высота экрана по видимой области: на некоторых телефонах 100dvh заходит под системные кнопки
function fitHeight() {
  const h = Math.round((window.visualViewport && window.visualViewport.height) || window.innerHeight);
  if (h > 200) document.documentElement.style.setProperty('--app-h', h + 'px');
}
fitHeight();
window.addEventListener('resize', fitHeight);
if (window.visualViewport) window.visualViewport.addEventListener('resize', fitHeight);
window.addEventListener('orientationchange', () => setTimeout(fitHeight, 300));
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(); });

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
