// Звуки синтезируются прямо в браузере (Web Audio), без файлов.
let ctx = null;
let muted = localStorage.getItem('muted') === '1';
let chatMuted = localStorage.getItem('chatMuted') === '1';

function ac() {
  if (!ctx) {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return null;
    ctx = new C();
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}
// Браузеры разрешают звук только после первого касания
['pointerdown', 'keydown', 'touchstart'].forEach((ev) => window.addEventListener(ev, () => ac(), { once: true, passive: true }));

export const isMuted = () => muted;
export function setMuted(m) { muted = m; localStorage.setItem('muted', m ? '1' : '0'); }
// Звуки чата выключаются отдельно
export const isChatMuted = () => chatMuted;
export function setChatMuted(m) { chatMuted = m; localStorage.setItem('chatMuted', m ? '1' : '0'); }

function tone(freq, start, dur, vol = 0.15, type = 'sine') {
  const c = ac(); if (!c) return;
  const t = c.currentTime + start;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination);
  o.start(t); o.stop(t + dur + 0.05);
}

function noise(start, dur, vol = 0.12, freq = 2500) {
  const c = ac(); if (!c) return;
  const t = c.currentTime + start;
  const len = Math.max(1, Math.floor(c.sampleRate * dur));
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = c.createBufferSource(); src.buffer = buf;
  const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 0.8;
  const g = c.createGain(); g.gain.value = vol;
  src.connect(f).connect(g).connect(c.destination);
  src.start(t);
}

export const sfx = {
  // мягкий колокольчик: твой ход
  turn() { if (muted) return; tone(880, 0, 0.5, 0.05); tone(1320, 0.12, 0.6, 0.03); },
  // друг зашёл в комнату
  join() { if (muted) return; tone(523, 0, 0.25, 0.05, 'triangle'); tone(659, 0.12, 0.25, 0.05, 'triangle'); tone(784, 0.24, 0.45, 0.05, 'triangle'); },
  // тасовка колоды
  shuffle() { if (muted) return; for (let i = 0; i < 14; i++) noise(i * 0.045 + (i > 6 ? 0.15 : 0), 0.04, 0.05, 1800 + Math.random() * 1500); },
  // новое сообщение в чате
  msg() { if (chatMuted) return; tone(1046, 0, 0.15, 0.03); tone(1568, 0.07, 0.2, 0.02); },
  // своё сообщение ушло
  // щелчок рации: выше при нажатии, ниже при отпускании
  radio(on) { if (muted) return; tone(on ? 1500 : 1000, 0, 0.05, 0.02, 'square'); },
  sent() { if (chatMuted) return; tone(1320, 0, 0.08, 0.015); },
  // тиканье часов
  tick(hi) { if (muted) return; tone(hi ? 2200 : 1700, 0, 0.03, 0.025, 'square'); },
  // карта легла на стол
  card() { if (muted) return; noise(0, 0.05, 0.04, 1200); },
};
