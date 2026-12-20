// Чат комнаты: постоянный DOM-элемент поверх игры, чтобы перерисовка стола не сбрасывала ввод.
let el = null, list = null, input = null, form = null;
let onSend = null;
let myId = null;
const shown = new Set();

function build() {
  el = document.createElement('div');
  el.className = 'chat';
  el.hidden = true;
  el.innerHTML = '<div class="chat-head"><b>Чат</b><button type="button" class="chat-close" title="Закрыть">✕</button></div><div class="chat-list"></div><form class="chat-form"><input maxlength="500" placeholder="Сообщение…" autocomplete="off" enterkeyhint="send"><button class="btn primary" type="submit">➤</button></form>';
  list = el.querySelector('.chat-list');
  input = el.querySelector('input');
  form = el.querySelector('form');
  el.querySelector('.chat-close').addEventListener('click', () => chat.hide());
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || !onSend) return;
    input.value = '';
    try { await onSend(text); } catch (ex) { input.value = text; addSystem(ex.message); }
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

export const chat = {
  open: false,
  init(userId, send) { if (!el) build(); myId = userId; onSend = send; },
  reset() { if (!el) return; list.replaceChildren(); shown.clear(); },
  setEmptyHint(text) { if (el && !list.children.length) addSystem(text); },
  add(m) {
    if (!el || shown.has(m.id)) return false;
    shown.add(m.id);
    const d = document.createElement('div');
    d.className = 'chat-msg' + (m.author === myId ? ' mine' : '');
    const who = document.createElement('div'); who.className = 'chat-who';
    const t = new Date(m.created_at);
    who.textContent = (m.author === myId ? 'Вы' : (m.name || 'Соперник')) + ' · ' + t.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    const body = document.createElement('div'); body.className = 'chat-body'; body.textContent = m.body;
    d.append(who, body);
    list.querySelectorAll('.chat-sys').forEach((x) => x.remove());
    list.append(d);
    list.scrollTop = list.scrollHeight;
    return true;
  },
  show() { if (!el) return; el.hidden = false; chat.open = true; list.scrollTop = list.scrollHeight; setTimeout(() => input.focus(), 50); },
  hide() { if (!el || !chat.open) return; el.hidden = true; chat.open = false; if (chat.onHide) chat.onHide(); },
  onHide: null,
};
