// Рация: держишь кнопку — друг слышит сразу. Голос идёт напрямую между телефонами (WebRTC),
// договариваются они через тот же канал игры. Звук в одну сторону: у каждого свой «передатчик».
const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];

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

export const radio = {
  talking: false,       // я сейчас говорю
  peerTalking: false,   // друг сейчас говорит
  status: '',           // '', 'connecting', 'ok'
  init(userId, signal, stateCb) {
    radio.stop(); me = userId; onState = stateCb || (() => {});
    // описания соединения превращаем в обычные объекты, иначе их не переслать
    send = signal ? (p) => signal(JSON.parse(JSON.stringify(p))) : null;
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
    if (!outPc || ['failed', 'closed', 'disconnected'].includes(outPc.connectionState)) connectOut();
  },
  release() { wantTalk = false; setTalk(false); },
  // Сигнал от второго игрока
  async signal(p) {
    if (!p || p.from === me) return;
    try {
      if (p.t === 'ptt') { radio.peerTalking = !!p.on; onState('peer'); return; }
      if (p.t === 'offer') {
        if (inPc) try { inPc.close(); } catch {}
        inPc = new RTCPeerConnection({ iceServers: ICE });
        inPc.onicecandidate = (e) => e.candidate && send && send({ t: 'ice', to: 'out', c: e.candidate, from: me });
        inPc.ontrack = (e) => {
          if (!audioEl) { audioEl = document.createElement('audio'); audioEl.autoplay = true; audioEl.setAttribute('playsinline', ''); document.body.append(audioEl); }
          audioEl.srcObject = e.streams[0] || new MediaStream([e.track]);
          audioEl.play().catch(() => {});
        };
        await inPc.setRemoteDescription(p.sdp);
        const ans = await inPc.createAnswer();
        await inPc.setLocalDescription(ans);
        send({ t: 'answer', sdp: inPc.localDescription, from: me });
      } else if (p.t === 'answer' && outPc) {
        await outPc.setRemoteDescription(p.sdp);
      } else if (p.t === 'ice') {
        // кандидат для нашего приёмника (to:'in') пришёл от передатчика друга
        const pc = p.to === 'in' ? inPc : outPc;
        if (pc) await pc.addIceCandidate(p.c).catch(() => {});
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
  const pc = new RTCPeerConnection({ iceServers: ICE });
  outPc = pc;
  stream.getAudioTracks().forEach((t) => pc.addTrack(t, stream));
  pc.onicecandidate = (e) => e.candidate && send && send({ t: 'ice', to: 'in', c: e.candidate, from: me });
  pc.onconnectionstatechange = () => {
    if (pc !== outPc) return;
    if (pc.connectionState === 'connected') { clearTimeout(connectTimer); radio.status = 'ok'; warned = false; onState('status'); }
    if (pc.connectionState === 'failed') { clearTimeout(connectTimer); radio.status = ''; onState('status'); noLink(); }
  };
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  send({ t: 'offer', sdp: pc.localDescription, from: me });
  clearTimeout(connectTimer);
  connectTimer = setTimeout(() => {
    if (pc !== outPc || pc.connectionState === 'connected') return;
    radio.status = ''; onState('status'); noLink();
  }, 9000);
}

function noLink() {
  if (warned) return;
  warned = true;
  fail('Рация не соединилась. Друг должен быть в этой партии, а мобильный интернет иногда не пускает прямую связь. Попробуйте Wi-Fi или отправьте голосовое в чате.');
}
