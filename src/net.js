// Сетевой слой: Supabase (боевой) или демо-режим в localStorage (для проверки без сервера).
import { createClient } from '@supabase/supabase-js';
import { CONFIG } from './config.js';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const fmtSec = (s) => Math.floor(s / 60) + ':' + String(Math.round(s) % 60).padStart(2, '0');
export function makeCode(n = 5) {
  let s = '';
  const a = new Uint32Array(n);
  crypto.getRandomValues(a);
  for (const x of a) s += CODE_ALPHABET[x % CODE_ALPHABET.length];
  return s;
}

function ruError(e) {
  const m = (e && (e.message || e.error_description || String(e))) || 'Ошибка';
  const map = [
    [/Invalid login credentials/i, 'Неверная почта или пароль'],
    [/Email not confirmed/i, 'Почта ещё не подтверждена. Откройте ссылку из письма.'],
    [/User already registered/i, 'Такая почта уже зарегистрирована. Войдите.'],
    [/Password should be at least/i, 'Пароль слишком короткий (минимум 6 символов)'],
    [/rate limit|too many/i, 'Слишком много попыток. Подождите немного и попробуйте снова.'],
    [/Unable to validate email|invalid format/i, 'Проверьте адрес почты'],
    [/Failed to fetch|NetworkError/i, 'Нет связи с сервером. Проверьте интернет.'],
  ];
  for (const [re, ru] of map) if (re.test(m)) return new Error(ru);
  return new Error(m);
}

// ---------------- Supabase ----------------
let turnCache = null;
function supabaseBackend() {
  const sb = createClient(CONFIG.supabaseUrl, CONFIG.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  const redirect = () => location.origin + location.pathname;
  const toUser = (u) => u && { id: u.id, email: u.email, name: (u.user_metadata && u.user_metadata.name) || u.email.split('@')[0] };

  return {
    kind: 'supabase',
    async getUser() {
      const { data } = await sb.auth.getSession();
      return toUser(data.session && data.session.user);
    },
    onAuth(cb) {
      sb.auth.onAuthStateChange((event, session) => cb(event, toUser(session && session.user)));
    },
    async signUp(email, password, name) {
      const { data, error } = await sb.auth.signUp({ email, password, options: { data: { name }, emailRedirectTo: redirect() } });
      if (error) throw ruError(error);
      // Supabase не говорит прямо о существующей почте: identities пустой
      if (data.user && data.user.identities && data.user.identities.length === 0) throw new Error('Такая почта уже зарегистрирована. Войдите.');
      return { needConfirm: !data.session };
    },
    async signIn(email, password) {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw ruError(error);
    },
    async resend(email) {
      const { error } = await sb.auth.resend({ type: 'signup', email, options: { emailRedirectTo: redirect() } });
      if (error) throw ruError(error);
    },
    async resetPassword(email) {
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: redirect() });
      if (error) throw ruError(error);
    },
    async updatePassword(password) {
      const { error } = await sb.auth.updateUser({ password });
      if (error) throw ruError(error);
    },
    async signOut() { await sb.auth.signOut(); },

    // Запись партии с ботом для разбора ходов (тихо, если таблицы ещё нет)
    async saveBotLog(id, name, state) {
      const { data: u } = await sb.auth.getUser();
      if (!u || !u.user) return;
      await sb.from('bot_logs').upsert({ id, user_id: u.user.id, name, state, updated_at: new Date().toISOString() });
    },

    async createGame(name, state) {
      for (let i = 0; i < 5; i++) {
        const { data: u } = await sb.auth.getUser();
        const { data, error } = await sb.from('games')
          .insert({ code: makeCode(), host: u.user.id, host_name: name, state })
          .select().single();
        if (!error) return data;
        if (!/duplicate|unique/i.test(error.message)) throw ruError(error);
      }
      throw new Error('Не удалось создать комнату, попробуйте ещё раз');
    },
    async joinGame(code, name) {
      const { data, error } = await sb.rpc('join_game', { p_code: code.trim().toUpperCase(), p_name: name });
      if (error) throw ruError(error);
      return data;
    },
    async getGame(id) {
      const { data, error } = await sb.from('games').select().eq('id', id).maybeSingle();
      if (error) throw ruError(error);
      return data;
    },
    async listGames() {
      const { data, error } = await sb.from('games').select().order('updated_at', { ascending: false }).limit(20);
      if (error) throw ruError(error);
      return data || [];
    },
    async saveState(id, state, version) {
      const { data, error } = await sb.rpc('save_state', { p_id: id, p_state: state, p_version: version });
      if (error) {
        if (/conflict/i.test(error.message)) { const e = new Error('conflict'); e.conflict = true; throw e; }
        throw ruError(error);
      }
      return data;
    },
    async deleteGame(id) {
      const { error } = await sb.rpc('leave_game', { p_id: id });
      if (error) throw ruError(error);
    },
    subscribe(id, cb, onMsg, onTyping, onSignal) {
      const ch = sb.channel('game-' + id, { config: { broadcast: { self: false } } })
        .on('broadcast', { event: 'typing' }, (p) => onTyping && onTyping(p.payload))
        .on('broadcast', { event: 'rtc' }, (p) => onSignal && onSignal(p.payload))
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'games', filter: 'id=eq.' + id }, (p) => cb(p.new))
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: 'game_id=eq.' + id }, (p) => onMsg && onMsg(p.new))
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages', filter: 'game_id=eq.' + id }, (p) => onMsg && onMsg(p.new, true))
        .subscribe();
      const off = () => sb.removeChannel(ch);
      off.typing = (author) => { ch.send({ type: 'broadcast', event: 'typing', payload: { author } }).catch(() => {}); };
      off.signal = (payload) => { ch.send({ type: 'broadcast', event: 'rtc', payload }).catch(() => {}); };
      return off;
    },
    // Голосовое: файл в хранилище «voice», в чате сообщение со ссылкой на него
    async sendVoice(gameId, name, blob, sec, replyTo) {
      const ext = /mp4|aac/.test(blob.type) ? 'm4a' : /ogg/.test(blob.type) ? 'ogg' : 'webm';
      const path = `${gameId}/${Date.now()}-${makeCode(6)}.${ext}`;
      const up = await sb.storage.from('voice').upload(path, blob, { contentType: blob.type || 'audio/webm' });
      if (up.error) throw new Error(/bucket|not found|policy|security/i.test(up.error.message) ? 'Голосовые заработают после SQL для голоса.' : up.error.message);
      const row = { game_id: gameId, name, body: '🎤 Голосовое ' + fmtSec(sec), audio: path };
      if (replyTo) row.reply_to = replyTo;
      const { data, error } = await sb.from('messages').insert(row).select().single();
      if (error) throw new Error(/audio/i.test(error.message) ? 'Голосовые заработают после SQL для голоса.' : ruError(error).message);
      return data;
    },
    async voiceUrl(path) {
      const { data, error } = await sb.storage.from('voice').createSignedUrl(path, 3600);
      if (error) throw ruError(error);
      return data.signedUrl;
    },
    async listMessages(gameId) {
      const { data, error } = await sb.from('messages').select().eq('game_id', gameId).order('id', { ascending: false }).limit(100);
      if (error) throw ruError(error);
      return (data || []).reverse();
    },
    async sendMessage(gameId, name, body, replyTo) {
      const row = { game_id: gameId, name, body };
      if (replyTo) row.reply_to = replyTo;
      const { data, error } = await sb.from('messages').insert(row).select().single();
      if (error) throw ruError(error);
      return data;
    },
    // Сервер-посредник для рации: адрес выдачи ключей хранится в базе, только для вошедших игроков
    async turnServers() {
      if (turnCache) return turnCache;
      const { data, error } = await sb.rpc('turn_url');
      if (error || !data) return [];
      const r = await fetch(data);
      const j = await r.json();
      turnCache = Array.isArray(j) ? j : (j.iceServers || []);
      return turnCache;
    },
    // Статистика: итог партии с другом сервер берёт из самой партии
    async recordMatch(gameId) {
      const { error } = await sb.rpc('record_match', { p_game: gameId });
      if (error) throw error;
    },
    async recordBotMatch(key, matchNo, name, rounds, finished) {
      const { error } = await sb.rpc('record_bot_match', { p_key: key, p_match_no: matchNo, p_name: name, p_rounds: rounds, p_finished: finished });
      if (error) throw error;
    },
    async saveTable(key, matchNo, round, exp) {
      const { error } = await sb.rpc('save_table', { p_key: key, p_match_no: matchNo, p_round: round, p_exp: exp });
      if (error) throw error;
    },
    async matchDeals(gameId) {
      const { data, error } = await sb.rpc('match_deals', { p_game: gameId });
      if (error) throw error;
      return data;
    },
    async saveAnalysis(key, matchNo, analysis) {
      const { error } = await sb.rpc('save_analysis', { p_key: key, p_match_no: matchNo, p_analysis: analysis });
      if (error) throw error;
    },
    async listResults() {
      const { data, error } = await sb.from('match_results').select().order('updated_at', { ascending: false }).limit(3000);
      if (error) throw ruError(error);
      return data || [];
    },
    // Закрытый журнал ходов: игроки могут только дописывать, читать его нельзя
    async appendLog(id, hist, deals) {
      const { error } = await sb.rpc('append_game_log', { p_id: id, p_hist: hist, p_deals: deals });
      if (error) throw error;
    },
    async toggleReaction(id, emoji) {
      const { data, error } = await sb.rpc('toggle_reaction', { p_id: id, p_emoji: emoji });
      if (error) throw ruError(error);
      return data;
    },
  };
}

// ---------------- Демо (localStorage + BroadcastChannel) ----------------
function demoBackend() {
  const bc = new BroadcastChannel('sledy-demo');
  const listeners = new Set();
  bc.onmessage = (e) => listeners.forEach((f) => f(e.data));
  const load = (k, d) => JSON.parse(localStorage.getItem('demo-' + k) || JSON.stringify(d));
  const save = (k, v) => localStorage.setItem('demo-' + k, JSON.stringify(v));
  let authCb = () => {};
  const me = () => JSON.parse(sessionStorage.getItem('demo-me') || 'null');
  const wait = () => new Promise((r) => setTimeout(r, 60));
  const putResult = (r) => {
    const list = load('results', []);
    const now = new Date().toISOString();
    const old = list.find((x) => x.game_key === r.game_key && x.match_no === r.match_no);
    const row = { ...r, score1: r.rounds.reduce((a, x) => a + x[0], 0), score2: r.rounds.reduce((a, x) => a + x[1], 0), updated_at: now, started_at: old ? old.started_at : now };
    if (old) Object.assign(old, row); else list.push(row);
    save('results', list);
  };

  return {
    kind: 'demo',
    async getUser() { return me(); },
    onAuth(cb) { authCb = cb; },
    async signUp(email, password, name) {
      await wait();
      const users = load('users', {});
      if (users[email]) throw new Error('Такая почта уже зарегистрирована. Войдите.');
      if (password.length < 6) throw new Error('Пароль слишком короткий (минимум 6 символов)');
      users[email] = { id: 'u-' + makeCode(8), email, name, password };
      save('users', users);
      return { needConfirm: false, demoAutoLogin: true };
    },
    async signIn(email, password) {
      await wait();
      const u = load('users', {})[email];
      if (!u || u.password !== password) throw new Error('Неверная почта или пароль');
      const user = { id: u.id, email: u.email, name: u.name };
      sessionStorage.setItem('demo-me', JSON.stringify(user));
      authCb('SIGNED_IN', user);
    },
    async resend() {}, async resetPassword() {}, async updatePassword() {},
    async signOut() { sessionStorage.removeItem('demo-me'); authCb('SIGNED_OUT', null); },
    async createGame(name, state) {
      await wait();
      const games = load('games', {});
      const g = { id: 'g-' + makeCode(8), code: makeCode(), host: me().id, guest: null, host_name: name, guest_name: null, state, version: 0, updated_at: new Date().toISOString() };
      games[g.id] = g; save('games', games);
      return g;
    },
    async joinGame(code, name) {
      await wait();
      const games = load('games', {});
      const g = Object.values(games).find((x) => x.code === code.trim().toUpperCase());
      if (!g) throw new Error('Комната не найдена');
      if (g.host === me().id || g.guest === me().id) return g;
      if (g.guest) throw new Error('В комнате уже два игрока');
      g.guest = me().id; g.guest_name = name; g.updated_at = new Date().toISOString();
      save('games', games); bc.postMessage(g); listeners.forEach((f) => f(g));
      return g;
    },
    async getGame(id) { return load('games', {})[id] || null; },
    async listGames() {
      const id = me().id;
      return Object.values(load('games', {})).filter((g) => g.host === id || g.guest === id)
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    },
    async saveState(id, state, version) {
      await wait();
      const games = load('games', {});
      const g = games[id];
      if (!g || g.version !== version) { const e = new Error('conflict'); e.conflict = true; throw e; }
      g.state = state; g.version++; g.updated_at = new Date().toISOString();
      save('games', games); bc.postMessage(g); listeners.forEach((f) => f(g));
      return g;
    },
    async deleteGame(id) {
      const games = load('games', {}); delete games[id]; save('games', games);
    },
    async recordMatch(gameId) {
      const g = load('games', {})[gameId]; if (!g || !g.guest) return;
      const rs = g.state.roundScores || []; if (!rs.length) return;
      putResult({ game_key: g.id, match_no: g.state.matchNo || 1, kind: 'friend', p1: g.host, p2: g.guest, p1_name: g.host_name, p2_name: g.guest_name, rounds: rs, finished: g.state.phase === 'matchEnd' });
    },
    async recordBotMatch(key, matchNo, name, rounds, finished) {
      putResult({ game_key: key, match_no: matchNo, kind: 'bot', p1: me().id, p2: null, p1_name: name, p2_name: 'Следопыт 🤖', rounds, finished });
    },
    async matchDeals() { return null; },
    async saveTable(key, matchNo, round, exp) {
      const list = load('results', []); const r = list.find((x) => x.game_key === key && x.match_no === matchNo);
      if (r) { r.tables = { ...(r.tables || {}), [round]: exp }; save('results', list); }
    },
    async saveAnalysis(key, matchNo, analysis) {
      const list = load('results', []); const r = list.find((x) => x.game_key === key && x.match_no === matchNo);
      if (r && r.finished && !r.analysis) { r.analysis = analysis; save('results', list); }
    },
    async listResults() {
      const id = me().id;
      return load('results', []).filter((r) => r.p1 === id || r.p2 === id).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    },
    subscribe(id, cb, onMsg, onTyping, onSignal) {
      const f = (g) => { if (g.rtc) { if (g.rtc.game_id === id && onSignal) onSignal(g.rtc.p); return; } if (g.typing) { if (g.typing.game_id === id && onTyping) onTyping(g.typing); return; } if (g.msg) { if (g.msg.game_id === id && onMsg) onMsg(g.msg, !!g.upd); return; } if (g.id === id) cb(g); };
      listeners.add(f);
      const off = () => listeners.delete(f);
      off.typing = (author) => bc.postMessage({ typing: { game_id: id, author } });
      off.signal = (p) => bc.postMessage({ rtc: { game_id: id, p } });
      return off;
    },
    async sendVoice(gameId, name, blob, sec, replyTo) {
      const audio = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob); });
      const m = await this.sendMessage(gameId, name, '🎤 Голосовое ' + fmtSec(sec), replyTo);
      const all = load('msgs', []); const x = all.find((y) => y.id === m.id); x.audio = audio; save('msgs', all);
      bc.postMessage({ msg: x, upd: true });
      return x;
    },
    async voiceUrl(path) { return path; },
    async listMessages(gameId) { return load('msgs', []).filter((m) => m.game_id === gameId).slice(-100); },
    async toggleReaction(id, emoji) {
      const all = load('msgs', []);
      const m = all.find((x) => x.id === id); if (!m) throw new Error('Сообщение не найдено');
      m.reactions = m.reactions || {};
      const arr = m.reactions[emoji] || [];
      const uid = me().id;
      m.reactions[emoji] = arr.includes(uid) ? arr.filter((x) => x !== uid) : [...arr, uid];
      if (!m.reactions[emoji].length) delete m.reactions[emoji];
      save('msgs', all);
      bc.postMessage({ msg: m, upd: true }); listeners.forEach((f) => f({ msg: m, upd: true }));
      return m;
    },
    async sendMessage(gameId, name, body, replyTo) {
      const all = load('msgs', []);
      const m = { id: Date.now() + Math.random(), game_id: gameId, author: me().id, name, body, reply_to: replyTo || null, reactions: {}, created_at: new Date().toISOString() };
      all.push(m); save('msgs', all);
      bc.postMessage({ msg: m }); listeners.forEach((f) => f({ msg: m }));
      return m;
    },
  };
}

export function createBackend() {
  const demo = new URLSearchParams(location.search).has('demo') || !CONFIG.supabaseUrl || !CONFIG.supabaseKey;
  return demo ? demoBackend() : supabaseBackend();
}
