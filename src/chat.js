import { sfx, isChatMuted, setChatMuted } from './sound.js';
// Чат комнаты: постоянный DOM-элемент поверх игры, чтобы перерисовка стола не сбрасывала ввод.
// Умеет отвечать на сообщение (цитата) и ставить реакции.
export const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🔥'];

let el = null, list = null, input = null, form = null, replyBar = null;
let api = { send: null, react: null };
let myId = null;
let replyTo = null;          // сообщение, на которое отвечаем
let menuFor = null;          // id сообщения с открытым меню
const msgs = new Map();      // id -> данные
const nodes = new Map();     // id -> DOM

function build() {
  el = document.createElement('div');
  el.className = 'chat';
  el.hidden = true;
  el.innerHTML = '<div class="chat-head"><b>Чат <span class="chat-typing" hidden></span></b><span class="chat-head-btns"><button type="button" class="chat-sound"></button><button type="button" class="chat-close" title="Закрыть">✕</button></span></div>'
    + '<div class="chat-list"></div>'
    + '<div class="chat-reply" hidden><div class="cr-text"></div><button type="button" class="cr-x" title="Не отвечать">✕</button></div>'
    + '<form class="chat-form"><input maxlength="500" placeholder="Сообщение…" autocomplete="off" enterkeyhint="send"><button class="btn primary" type="submit">➤</button></form>';
  list = el.querySelector('.chat-list');
  input = el.querySelector('input');
  form = el.querySelector('form');
  replyBar = el.querySelector('.chat-reply');
  el.querySelector('.chat-close').addEventListener('click', () => chat.hide());
  const snd = el.querySelector('.chat-sound');
  const paintSnd = () => { snd.textContent = isChatMuted() ? '🔕' : '🔔'; snd.title = isChatMuted() ? 'Включить звуки чата' : 'Выключить звуки чата'; snd.classList.toggle('off', isChatMuted()); };
  paintSnd();
  snd.addEventListener('click', () => { setChatMuted(!isChatMuted()); paintSnd(); if (!isChatMuted()) sfx.msg(); });
  el.querySelector('.cr-x').addEventListener('click', () => setReply(null));
  list.addEventListener('click', (e) => { if (e.target === list) closeMenu(); });
  let lastTyping = 0;
  input.addEventListener('input', () => {
    if (!input.value.trim() || !api.typing) return;
    const now = Date.now();
    if (now - lastTyping > 2000) { lastTyping = now; api.typing(); }
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || !api.send) return;
    const rt = replyTo ? replyTo.id : null;
    input.value = '';
    setReply(null);
    try { await api.send(text, rt); } catch (ex) { input.value = text; addSystem(ex.message); }
  });
  document.body.append(el);
}

function addSystem(text) {
  const d = document.createElement('div');
  d.className = 'chat-sys';
  d.textContent = text;
  list.append(d);
  list.scrollTop = list.scrollHeight;
}

function who(m) { return m.author === myId ? 'Вы' : (m.name || 'Соперник'); }
function short(t) { return t.length > 60 ? t.slice(0, 60) + '…' : t; }

function setReply(m) {
  replyTo = m;
  if (!replyBar) return;
  if (!m) { replyBar.hidden = true; return; }
  replyBar.hidden = false;
  replyBar.querySelector('.cr-text').textContent = '↩ ' + who(m) + ': ' + short(m.body);
  input.focus();
}

function closeMenu() {
  if (menuFor === null) return;
  const n = nodes.get(menuFor);
  menuFor = null;
  if (n) { const x = n.querySelector('.cm-menu'); if (x) x.remove(); }
}

function openMenu(id) {
  const same = menuFor === id;
  closeMenu();
  if (same) return;
  const m = msgs.get(id); const n = nodes.get(id);
  if (!m || !n) return;
  menuFor = id;
  const menu = document.createElement('div');
  menu.className = 'cm-menu';
  for (const e of REACTIONS) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = e;
    b.addEventListener('click', (ev) => { ev.stopPropagation(); closeMenu(); toggle(id, e); });
    menu.append(b);
  }
  const r = document.createElement('button'); r.type = 'button'; r.className = 'cm-reply'; r.textContent = '↩ Ответить';
  r.addEventListener('click', (ev) => { ev.stopPropagation(); closeMenu(); setReply(m); });
  menu.append(r);
  n.append(menu);
  if (n === list.lastElementChild) list.scrollTop = list.scrollHeight;
}

async function toggle(id, emoji) {
  if (!api.react) return;
  try { const m = await api.react(id, emoji); if (m) chat.update(m); }
  catch (ex) { addSystem(/reaction|function|toggle_reaction|schema/i.test(ex.message) ? 'Реакции заработают после SQL для чата.' : ex.message); }
}

function renderMsg(m) {
  const d = nodes.get(m.id) || document.createElement('div');
  d.className = 'chat-msg' + (m.author === myId ? ' mine' : '');
  d.replaceChildren();
  const w = document.createElement('div'); w.className = 'chat-who';
  const t = new Date(m.created_at);
  w.textContent = who(m) + ' · ' + t.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  d.append(w);
  if (m.reply_to) {
    const q = document.createElement('div'); q.className = 'chat-quote';
    const src = msgs.get(m.reply_to);
    q.textContent = src ? who(src) + ': ' + short(src.body) : 'сообщение';
    q.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const n = nodes.get(m.reply_to);
      if (n) { n.scrollIntoView({ block: 'center', behavior: 'smooth' }); n.classList.add('flash'); setTimeout(() => n.classList.remove('flash'), 1200); }
    });
    d.append(q);
  }
  const body = document.createElement('div'); body.className = 'chat-body'; body.textContent = m.body;
  d.append(body);
  const re = m.reactions && typeof m.reactions === 'object' ? m.reactions : {};
  const keys = REACTIONS.filter((e) => Array.isArray(re[e]) && re[e].length);
  if (keys.length) {
    const row = document.createElement('div'); row.className = 'chat-reacts';
    for (const e of keys) {
      const b = document.createElement('button'); b.type = 'button';
      b.className = 'rchip' + (re[e].includes(myId) ? ' on' : '');
      b.textContent = e + (re[e].length > 1 ? ' ' + re[e].length : '');
      b.addEventListener('click', (ev) => { ev.stopPropagation(); toggle(m.id, e); });
      row.append(b);
    }
    d.append(row);
  }
  const more = document.createElement('button'); more.type = 'button'; more.className = 'cm-more'; more.title = 'Ответить или реакция'; more.textContent = '↩ 🙂';
  more.addEventListener('click', (ev) => { ev.stopPropagation(); openMenu(m.id); });
  d.append(more);
  if (!nodes.has(m.id)) {
    d.addEventListener('click', () => openMenu(m.id));
    d.addEventListener('contextmenu', (ev) => { ev.preventDefault(); openMenu(m.id); });
    nodes.set(m.id, d);
  }
  if (menuFor === m.id) { menuFor = null; openMenu(m.id); }
  return d;
}

export const chat = {
  open: false,
  init(userId, send, react, typing) { if (!el) build(); myId = userId; api = { send, react, typing }; },
  // Соперник печатает: имя или null
  setTyping(name) {
    if (!el) return;
    const t = el.querySelector('.chat-typing');
    t.hidden = !name;
    t.textContent = name ? '· ' + name + ' печатает…' : '';
  },
  reset() { if (!el) return; list.replaceChildren(); msgs.clear(); nodes.clear(); menuFor = null; setReply(null); },
  setEmptyHint(text) { if (el && !list.children.length) addSystem(text); },
  // Новое сообщение. Возвращает true, если его раньше не было.
  add(m) {
    if (!el) return false;
    if (msgs.has(m.id)) { chat.update(m); return false; }
    msgs.set(m.id, m);
    list.querySelectorAll('.chat-sys').forEach((x) => x.remove());
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
    list.append(renderMsg(m));
    if (atBottom || m.author === myId) list.scrollTop = list.scrollHeight;
    return true;
  },
  // Изменение сообщения (реакции)
  update(m) {
    if (!el || !msgs.has(m.id)) return;
    msgs.set(m.id, { ...msgs.get(m.id), ...m });
    renderMsg(msgs.get(m.id));
  },
  show() { if (!el) return; el.hidden = false; chat.open = true; list.scrollTop = list.scrollHeight; setTimeout(() => input.focus(), 50); },
  hide() { if (!el || !chat.open) return; el.hidden = true; chat.open = false; closeMenu(); if (chat.onHide) chat.onHide(); },
  onHide: null,
};
