// Рация: держишь кнопку — друг слышит сразу. Голос идёт напрямую между телефонами (WebRTC),
// договариваются они через тот же канал игры. Звук в одну сторону: у каждого свой «передатчик».
import { CONFIG } from './config.js';
import { startSend, stopSend, sending, receive, wakeAudio, hearing, monitor } from './relay.js';
// Сколько ждать прямого соединения, прежде чем пустить голос через сервер
const DIRECT_WAIT = 6000;
const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }, ...(CONFIG.turn || [])];
let extraIce = [];       // сервер-посредник (TURN), если настроен
let getIce = null;
let gotAnswer = false;
let retryTimer = null, retryN = 0;
// Голос только через посредника, когда он настроен: тогда устройства не узнают адреса друг друга
// ?forceRelay — для проверки: прямое соединение заведомо не поднимется
const FORCE_RELAY = typeof location !== 'undefined' && /forceRelay/.test(location.search);
const pcConfig = () => FORCE_RELAY ? { iceServers: [], iceTransportPolicy: 'relay' } : (extraIce.length ? { iceServers: extraIce, iceTransportPolicy: 'relay' } : { iceServers: iceServers() });
// Связь пропала или не установилась, а рация включена: пробуем снова, всё реже
function scheduleRetry() {
  clearTimeout(retryTimer);
  if (!talking || !stream) return;
  const wait = Math.min(20000, 3000 * Math.pow(1.6, retryN++));
  retryTimer = setTimeout(() => { if (talking && stream && radio.status !== 'ok') connectOut(); }, wait);
}
const iceServers = () => [...ICE, ...extraIce];
async function loadIce() { if (!getIce) return; try { const x = await getIce(); if (Array.isArray(x)) extraIce = x; } catch {} }

let send = null;        // отправить сигнал второму игроку
let me = null;
let onState = () => {};
let stream = null;      // микрофон
let outPc = null;       // наш передатчик
let inPc = null;        // приёмник голоса друга
let audioEl = null;
let talking = false;
let wantTalk = false;
let connectTimer = null;
let warned = false;
const pending = { in: [], out: [] };   // кандидаты, пришедшие раньше описания соединения
// У каждой попытки связи свой номер: ответы и кандидаты от старых попыток не путаются с новой
let outId = null, inId = null;
const newId = () => Math.random().toString(36).slice(2, 10);
// старые версии игры номер не присылают — их сигналы принимаем как раньше
const matches = (p, id) => !p.id || p.id === id;
async function flush(which) {
  const pc = which === 'in' ? inPc : outPc;
  if (!pc || !pc.remoteDescription) return;
  const list = pending[which]; pending[which] = [];
  const id = which === 'in' ? inId : outId;
  for (const x of list) if (matches(x, id)) await pc.addIceCandidate(x.c).catch(() => {});
}

export const radio = {
  talking: false,       // я сейчас говорю
  peerTalking: false,   // друг сейчас говорит
  status: '',           // '', 'connecting', 'ok'
  init(userId, signal, stateCb, iceFn) {
    radio.stop(); me = userId; onState = stateCb || (() => {}); wakeAudio();
    getIce = iceFn || null; loadIce();
    // описания соединения превращаем в обычные объекты, иначе их не переслать
    send = signal ? (p) => signal(JSON.parse(JSON.stringify(p))) : null;
    // сообщаем другу, что зашли: если у него включена рация, он заново подключится к нам
    if (send) setTimeout(() => send && send({ t: 'hello', from: me }), 1500);
  },
  stop() {
    talking = wantTalk = false; radio.talking = radio.peerTalking = false; radio.status = '';
    clearTimeout(connectTimer); clearTimeout(retryTimer); retryN = 0; dropRelay();
    for (const pc of [outPc, inPc]) if (pc) try { pc.close(); } catch {}
    outPc = inPc = null;
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null; send = null;
    if (audioEl) { audioEl.srcObject = null; }
  },
  async press() {
    if (!send) return;
    wantTalk = true;
    if (!navigator.mediaDevices || !window.RTCPeerConnection) { fail('На этом устройстве рация не поддерживается.'); return; }
    if (!stream) {
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true } }); }
      catch { fail('Нет доступа к микрофону. Разрешите его в настройках браузера.'); wantTalk = false; return; }
      stream.getAudioTracks().forEach((t) => { t.enabled = false; });
    }
    if (!wantTalk) return; // уже отпустил, пока спрашивали микрофон
    setTalk(true);
    if (radio.status === 'fail' && outPc) useRelay();
    if (!outPc || radio.status === 'fail' || ['failed', 'closed', 'disconnected'].includes(outPc.connectionState)) connectOut();
  },
  wanted() { return wantTalk; },
  release() { clearTimeout(retryTimer); retryN = 0; wantTalk = false; setTalk(false); dropRelay(); if (radio.status === 'relay') radio.status = 'fail'; if (radio.status === 'fail') warned = false; },
  // Сигнал от второго игрока
  async signal(p) {
    if (!p || p.from === me) return;
    try {
      if (p.t === 'hello') { if (talking && stream) connectOut(); return; }
      if (p.t === 'au') { receive(p); return; }
      if (p.t === 'ptt') { radio.peerTalking = !!p.on; onState('peer'); return; }
      if (p.t === 'offer') {
        if (inPc) try { inPc.close(); } catch {}
        pending.in = pending.in.filter((x) => p.id && x.id === p.id);
        inId = p.id || null;
        const myIn = inId;
        inPc = new RTCPeerConnection(pcConfig());
        inPc.onicecandidate = (e) => e.candidate && send && send({ t: 'ice', to: 'out', c: e.candidate, from: me, ...(myIn ? { id: myIn } : {}) });
        inPc.ontrack = (e) => {
          if (!audioEl) { audioEl = document.createElement('audio'); audioEl.autoplay = true; audioEl.setAttribute('playsinline', ''); document.body.append(audioEl); }
          audioEl.srcObject = e.streams[0] || new MediaStream([e.track]);
          audioEl.play().catch(() => {});
          monitor(audioEl.srcObject);
        };
        const pc = inPc;
        await pc.setRemoteDescription(p.sdp);
        if (pc !== inPc) return;
        await flush('in');
        const ans = await inPc.createAnswer();
        await inPc.setLocalDescription(ans);
        send({ t: 'answer', sdp: inPc.localDescription, from: me, ...(myIn ? { id: myIn } : {}) });
      } else if (p.t === 'answer' && outPc && !outPc.remoteDescription && matches(p, outId)) {
        gotAnswer = true;
        await outPc.setRemoteDescription(p.sdp);
        await flush('out');
      } else if (p.t === 'ice') {
        // кандидат для нашего приёмника (to:'in') пришёл от передатчика друга
        const which = p.to === 'in' ? 'in' : 'out';
        const pc = which === 'in' ? inPc : outPc;
        const id = which === 'in' ? inId : outId;
        if (pc && pc.remoteDescription && matches(p, id)) await pc.addIceCandidate(p.c).catch(() => {});
        else if (!pc || !pc.remoteDescription) pending[which].push({ c: p.c, id: p.id });
      }
    } catch (ex) { console.warn('radio', ex); }
  },
};

// Пока друг говорит, свой микрофон приглушаем (эхоподавление выключено, чтобы друга было громко слышно)
setInterval(() => {
  if (!stream || !talking) return;
  const on = !hearing();
  stream.getAudioTracks().forEach((t) => { if (t.enabled !== on) t.enabled = on; });
}, 100);
function setTalk(on) {
  if (talking === on) return;
  talking = on; radio.talking = on;
  if (stream) stream.getAudioTracks().forEach((t) => { t.enabled = on; });
  if (send) send({ t: 'ptt', on, from: me });
  onState('me');
}

function fail(text) { onState('error', text); }
function useRelay() {
  if (!talking || !stream || !send) return;
  const was = sending();
  startSend(stream, (p) => send && send({ ...p, from: me }));
  if (!sending()) return;
  if (!was || radio.status !== 'relay') { radio.status = 'relay'; onState('status'); }
}
function dropRelay() { if (sending()) stopSend(); }

async function connectOut() {
  if (outPc) try { outPc.close(); } catch {}
  if (!sending()) { radio.status = 'connecting'; onState('status'); }
  pending.out = []; gotAnswer = false;
  const id = outId = newId();
  if (!extraIce.length) await loadIce();
  if (id !== outId) return; // пока ждали, началась более новая попытка
  const pc = new RTCPeerConnection(pcConfig());
  outPc = pc;
  stream.getAudioTracks().forEach((t) => pc.addTrack(t, stream));
  pc.onicecandidate = (e) => e.candidate && send && send({ t: 'ice', to: 'in', c: e.candidate, from: me, id });
  pc.onconnectionstatechange = () => {
    if (pc !== outPc) return;
    if (pc.connectionState === 'connected') { clearTimeout(connectTimer); clearTimeout(retryTimer); retryN = 0; dropRelay(); radio.status = 'ok'; warned = false; onState('status'); }
    if (pc.connectionState === 'failed') { clearTimeout(connectTimer); radio.status = 'fail'; useRelay(); if (radio.status !== 'relay') { onState('status'); noLink(); } scheduleRetry(); }
    if (pc.connectionState === 'disconnected') {
      // короткий обрыв часто проходит сам; если нет — переподключаемся
      if (!sending()) { radio.status = 'connecting'; onState('status'); }
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => { if (pc === outPc && pc.connectionState !== 'connected' && talking) connectOut(); }, 4000);
    }
  };
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  if (pc !== outPc) return;
  send({ t: 'offer', sdp: pc.localDescription, from: me, id });
  clearTimeout(connectTimer);
  connectTimer = setTimeout(() => {
    if (pc !== outPc || pc.connectionState === 'connected') return;
    radio.status = 'fail'; useRelay(); if (radio.status !== 'relay') { onState('status'); noLink(); } scheduleRetry();
  }, DIRECT_WAIT);
}

function noLink() {
  if (warned) return;
  warned = true;
  fail(gotAnswer
    ? 'Рация: связь между вашими интернетами сейчас не проходит. Пробую подключиться снова, а пока можно отправлять голосовые в чате.'
    : 'Рация: друг не ответил. Он не в этой партии или у него старая версия игры, пусть перезапустит игру.');
}
