// Рация: держишь кнопку — друг слышит сразу. Голос идёт напрямую между телефонами (WebRTC),
// договариваются они через тот же канал игры. Звук в одну сторону: у каждого свой «передатчик».
import { CONFIG } from './config.js';
const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }, ...(CONFIG.turn || [])];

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
async function flush(which) {
  const pc = which === 'in' ? inPc : outPc;
  if (!pc || !pc.remoteDescription) return;
  const list = pending[which]; pending[which] = [];
  for (const c of list) await pc.addIceCandidate(c).catch(() => {});
}

export const radio = {
  talking: false,       // я сейчас говорю
  peerTalking: false,   // друг сейчас говорит
  status: '',           // '', 'connecting', 'ok'
  init(userId, signal, stateCb) {
    radio.stop(); me = userId; onState = stateCb || (() => {});
    // описания соединения превращаем в обычные объекты, иначе их не переслать
    send = signal ? (p) => signal(JSON.parse(JSON.stringify(p))) : null;
    // сообщаем другу, что зашли: если у него включена рация, он заново подключится к нам
    if (send) setTimeout(() => send && send({ t: 'hello', from: me }), 1500);
  },
  stop() {
    talking = wantTalk = false; radio.talking = radio.peerTalking = false; radio.status = '';
    clearTimeout(connectTimer);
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
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
      catch { fail('Нет доступа к микрофону. Разрешите его в настройках браузера.'); wantTalk = false; return; }
      stream.getAudioTracks().forEach((t) => { t.enabled = false; });
    }
    if (!wantTalk) return; // уже отпустил, пока спрашивали микрофон
    setTalk(true);
    if (!outPc || radio.status === 'fail' || ['failed', 'closed', 'disconnected'].includes(outPc.connectionState)) connectOut();
  },
  wanted() { return wantTalk; },
  release() { wantTalk = false; setTalk(false); if (radio.status === 'fail') warned = false; },
  // Сигнал от второго игрока
  async signal(p) {
    if (!p || p.from === me) return;
    try {
      if (p.t === 'hello') { if (talking && stream) connectOut(); return; }
      if (p.t === 'ptt') { radio.peerTalking = !!p.on; onState('peer'); return; }
      if (p.t === 'offer') {
        if (inPc) try { inPc.close(); } catch {}
        pending.in = [];
        inPc = new RTCPeerConnection({ iceServers: ICE });
        inPc.onicecandidate = (e) => e.candidate && send && send({ t: 'ice', to: 'out', c: e.candidate, from: me });
        inPc.ontrack = (e) => {
          if (!audioEl) { audioEl = document.createElement('audio'); audioEl.autoplay = true; audioEl.setAttribute('playsinline', ''); document.body.append(audioEl); }
          audioEl.srcObject = e.streams[0] || new MediaStream([e.track]);
          audioEl.play().catch(() => {});
        };
        const pc = inPc;
        await pc.setRemoteDescription(p.sdp);
        if (pc !== inPc) return;
        await flush('in');
        const ans = await inPc.createAnswer();
        await inPc.setLocalDescription(ans);
        send({ t: 'answer', sdp: inPc.localDescription, from: me });
      } else if (p.t === 'answer' && outPc && !outPc.remoteDescription) {
        await outPc.setRemoteDescription(p.sdp);
        await flush('out');
      } else if (p.t === 'ice') {
        // кандидат для нашего приёмника (to:'in') пришёл от передатчика друга
        const which = p.to === 'in' ? 'in' : 'out';
        const pc = which === 'in' ? inPc : outPc;
        if (pc && pc.remoteDescription) await pc.addIceCandidate(p.c).catch(() => {});
        else pending[which].push(p.c);
      }
    } catch (ex) { console.warn('radio', ex); }
  },
};

function setTalk(on) {
  if (talking === on) return;
  talking = on; radio.talking = on;
  if (stream) stream.getAudioTracks().forEach((t) => { t.enabled = on; });
  if (send) send({ t: 'ptt', on, from: me });
  onState('me');
}

function fail(text) { onState('error', text); }

async function connectOut() {
  if (outPc) try { outPc.close(); } catch {}
  radio.status = 'connecting'; onState('status');
  pending.out = [];
  const pc = new RTCPeerConnection({ iceServers: ICE });
  outPc = pc;
  stream.getAudioTracks().forEach((t) => pc.addTrack(t, stream));
  pc.onicecandidate = (e) => e.candidate && send && send({ t: 'ice', to: 'in', c: e.candidate, from: me });
  pc.onconnectionstatechange = () => {
    if (pc !== outPc) return;
    if (pc.connectionState === 'connected') { clearTimeout(connectTimer); radio.status = 'ok'; warned = false; onState('status'); }
    if (pc.connectionState === 'failed') { clearTimeout(connectTimer); radio.status = 'fail'; onState('status'); noLink(); }
  };
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  send({ t: 'offer', sdp: pc.localDescription, from: me });
  clearTimeout(connectTimer);
  connectTimer = setTimeout(() => {
    if (pc !== outPc || pc.connectionState === 'connected') return;
    radio.status = 'fail'; onState('status'); noLink();
  }, 10000);
}

function noLink() {
  if (warned) return;
  warned = true;
  fail('Рация не соединилась. Друг должен быть в этой партии, а мобильный интернет иногда не пускает прямую связь. Попробуйте Wi-Fi или отправьте голосовое в чате.');
}
