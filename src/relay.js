// Запасной путь рации: если напрямую телефоны не соединились, голос идёт через сервер игры
// (тот же канал, по которому ходят сигналы). Адресов друг друга игроки при этом не видят.
// Звук сжимается (8 кГц, 4 бита, IMA ADPCM), отправляется кусками по 0,4 с и только когда человек говорит.
const RATE = 8000, CHUNK = 3200;
const STEPS = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767];
const IDX = [-1, -1, -1, -1, 2, 4, 6, 8];

function encode(pcm) {   // Int16Array → Uint8Array (2 сэмпла на байт)
  const out = new Uint8Array(Math.ceil(pcm.length / 2));
  let pred = 0, idx = 0;
  for (let i = 0; i < pcm.length; i++) {
    const step = STEPS[idx];
    let diff = pcm[i] - pred, code = 0;
    if (diff < 0) { code = 8; diff = -diff; }
    let d = step >> 3;
    if (diff >= step) { code |= 4; diff -= step; d += step; }
    if (diff >= step >> 1) { code |= 2; diff -= step >> 1; d += step >> 1; }
    if (diff >= step >> 2) { code |= 1; d += step >> 2; }
    pred += code & 8 ? -d : d;
    pred = Math.max(-32768, Math.min(32767, pred));
    idx = Math.max(0, Math.min(88, idx + IDX[code & 7]));
    if (i & 1) out[i >> 1] |= code << 4; else out[i >> 1] = code;
  }
  return out;
}
function decode(bytes, n) {   // Uint8Array → Float32Array
  const out = new Float32Array(n);
  let pred = 0, idx = 0;
  for (let i = 0; i < n; i++) {
    const code = i & 1 ? bytes[i >> 1] >> 4 : bytes[i >> 1] & 15;
    const step = STEPS[idx];
    let d = step >> 3;
    if (code & 4) d += step; if (code & 2) d += step >> 1; if (code & 1) d += step >> 2;
    pred += code & 8 ? -d : d;
    pred = Math.max(-32768, Math.min(32767, pred));
    idx = Math.max(0, Math.min(88, idx + IDX[code & 7]));
    out[i] = pred / 32768;
  }
  return out;
}
const toB64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return btoa(s); };
const fromB64 = (b) => { const s = atob(b); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };

let ctx = null;
function audioCtx() {
  if (!ctx) { const C = window.AudioContext || window.webkitAudioContext; if (!C) return null; ctx = new C(); }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}
// На телефонах звук разрешается только после касания экрана — будим его при любом касании
let woke = false;
export function wakeAudio() {
  if (woke) return; woke = true;
  const f = () => { if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {}); };
  document.addEventListener('pointerdown', f, true);
  document.addEventListener('touchend', f, true);
}

// ---- передача ----
let proc = null, src = null, mute = null, buf = [], seq = 0, hang = 0, sendFn = null, gain = 4;
export function startSend(stream, send) {
  sendFn = send;
  if (proc) return;
  const c = audioCtx(); if (!c || !stream) return;
  src = c.createMediaStreamSource(stream);
  proc = c.createScriptProcessor(4096, 1, 1);
  mute = c.createGain(); mute.gain.value = 0;
  const ratio = c.sampleRate / RATE; let pos = 0;
  proc.onaudioprocess = (e) => {
    const x = e.inputBuffer.getChannelData(0);
    // простое понижение частоты: среднее по окну
    for (; pos < x.length; pos += ratio) {
      const a = Math.floor(pos), b = Math.min(x.length, Math.floor(pos + ratio));
      let s = 0; for (let i = a; i < b; i++) s += x[i];
      buf.push(b > a ? s / (b - a) : x[a]);
    }
    pos -= x.length;
    while (buf.length >= CHUNK) {
      const part = buf.splice(0, CHUNK);
      let e2 = 0; for (const v of part) e2 += v * v;
      // пока слышен друг, свой микрофон не шлём: как в настоящей рации, говорит один
      if (hearing()) { hang = 0; continue; }
      const loud = Math.sqrt(e2 / CHUNK) > 0.012;
      if (loud) hang = 2; else if (hang > 0) hang--; else continue;   // тишину не шлём
      // выравниваем громкость: тихий голос поднимаем до нормального уровня (не больше чем в 12 раз)
      const rms = Math.sqrt(e2 / CHUNK);
      const want = Math.min(12, 0.16 / Math.max(rms, 1e-4));
      gain = loud ? gain * 0.5 + want * 0.5 : Math.min(gain, want);
      const pcm = new Int16Array(CHUNK);
      for (let i = 0; i < CHUNK; i++) { const v = Math.tanh(part[i] * gain * 1.2) / 1.2; pcm[i] = Math.round(Math.max(-1, Math.min(1, v)) * 32767); }
      if (sendFn) sendFn({ t: 'au', s: seq++, n: CHUNK, d: toB64(encode(pcm)) });
    }
  };
  src.connect(proc); proc.connect(mute); mute.connect(c.destination);
}
export function stopSend() {
  if (proc) { try { src.disconnect(); proc.disconnect(); mute.disconnect(); } catch {} }
  proc = src = mute = null; buf = []; hang = 0; sendFn = null;
}
export const sending = () => !!proc;

// ---- приём ----
let playAt = 0, out = null;
// Выход погромче: усиление и ограничитель, чтобы не хрипело
function outNode(c) {
  if (out) return out;
  const g = c.createGain(); g.gain.value = 2.2;
  const comp = c.createDynamicsCompressor();
  comp.threshold.value = -10; comp.knee.value = 6; comp.ratio.value = 12; comp.attack.value = 0.003; comp.release.value = 0.2;
  g.connect(comp); comp.connect(c.destination);
  return (out = g);
}
export function receive(p) {
  const c = audioCtx(); if (!c || !p || !p.d) return;
  const pcm = decode(fromB64(p.d), Math.min(p.n || CHUNK, 16000));
  const n = Math.round((pcm.length * c.sampleRate) / RATE);
  const ab = c.createBuffer(1, n, c.sampleRate);
  const out = ab.getChannelData(0); const k = RATE / c.sampleRate;
  for (let i = 0; i < n; i++) { const t = i * k, a = Math.floor(t), f = t - a; out[i] = pcm[a] * (1 - f) + (pcm[Math.min(pcm.length - 1, a + 1)] || 0) * f; }
  const node = c.createBufferSource(); node.buffer = ab; node.connect(outNode(c));
  const now = c.currentTime;
  if (playAt < now + 0.05 || playAt > now + 1.5) playAt = now + 0.15;   // небольшой запас от рывков сети
  node.start(playAt); playAt += ab.duration;
  rxUntil = Math.max(rxUntil, performance.now() + (playAt - now) * 1000 + 300);
}

// Друг сейчас слышен (через сервер или напрямую)
let rxUntil = 0;
export const hearing = () => performance.now() < rxUntil;
// Прямое соединение: следим за громкостью входящего звука, чтобы знать, когда друг говорит
let mon = null;
export function monitor(stream) {
  const c = audioCtx(); if (!c || !stream) return;
  try { if (mon) { mon.src.disconnect(); clearInterval(mon.t); } } catch {}
  const src = c.createMediaStreamSource(stream);
  const an = c.createAnalyser(); an.fftSize = 512; src.connect(an);
  const data = new Float32Array(an.fftSize);
  const t = setInterval(() => {
    an.getFloatTimeDomainData(data);
    let e = 0; for (const v of data) e += v * v;
    if (Math.sqrt(e / data.length) > 0.02) rxUntil = Math.max(rxUntil, performance.now() + 500);
  }, 80);
  mon = { src, t };
}
