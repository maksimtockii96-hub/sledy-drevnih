import puppeteer from 'puppeteer-core';
const URL = 'http://localhost:8765/?demo';
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows'], protocolTimeout: 20000, headless: 'new' });
const ctx = b.defaultBrowserContext();
const A = await b.newPage(); const B = await b.newPage();
for (const p of [A, B]) { await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); p.on('pageerror', (e) => console.log('PAGEERR', e.message)); p.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text()); }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function register(p, name, email) {
  await p.bringToFront();
  await p.goto(URL); await sleep(300);
  await p.screenshot({ path: `/tmp/shots/auth-${name}.png` });
  await p.evaluate(() => [...document.querySelectorAll('.tab')][1].click());
  await p.type('input[type=text]', name); await p.$eval('input[type=email]', (e) => { e.value = ''; }); await p.type('input[type=email]', email); await p.type('input[type=password]', 'secret1');
  await p.click('button[type=submit]'); await sleep(400);
}
await register(A, 'Макс', 'a@x.ru');
await A.bringToFront();
await A.evaluate(() => [...document.querySelectorAll('button')].find((x) => x.textContent.includes('с другом')).click());
await sleep(400);
await A.screenshot({ path: '/tmp/shots/lobby.png' });
console.log('lobby ok');
const code = await A.$eval('.big-code', (e) => e.textContent);
await register(B, 'Друг', 'b@x.ru');
console.log('B after reg:', (await B.evaluate(() => document.body.innerText)).slice(0,150).replace(/\n/g,' / '));
await B.goto('http://localhost:8765/?demo#/join/' + code); await sleep(800);
console.log('B after join:', (await B.evaluate(() => document.body.innerText)).slice(0,150).replace(/\n/g,' / '));
await A.bringToFront(); await sleep(600);
console.log('joined');
await A.screenshot({ path: '/tmp/shots/game-A.png' });
await B.screenshot({ path: '/tmp/shots/game-B.png' });
// Сыграть ходы, пока не кончится раунд
async function turn(p) {
  await p.bringToFront();
  return p.evaluate(async () => {
    const sl = (ms) => new Promise((r) => setTimeout(r, ms));
    const hint = document.querySelector('.hint-bar')?.textContent || '';
    if (!hint.startsWith('Твой ход') && !hint.startsWith('Выложи') && !hint.startsWith('Теперь возьми')) return 'wait';
    if (hint.startsWith('Твой ход')) {
      const cards = [...document.querySelectorAll('.hand .card')];
      cards[Math.floor(Math.random() * cards.length)].click(); await sl(50);
      const btns = [...document.querySelectorAll('.actions .btn')];
      if (!btns[0].disabled && Math.random() < .7) btns[0].click(); else btns[1].click();
      await sl(250);
    }
    const t = [...document.querySelectorAll('.board .target, .deck.target')];
    if (!t.length) return 'notarget';
    (Math.random() < .7 ? t[t.length - 1] : t[0]).click();
    await sl(250);
    return 'ok';
  });
}
let n = 0, shot = false, shot2 = false;
for (let i = 0; i < 400; i++) {
  const ended = await A.$('.modal .score-table');
  if (ended) break;
  for (const p of [A, B]) { const r = await turn(p); if (r === 'ok') n++; }
  if (n > 14 && !shot) { shot = true; await A.screenshot({ path: '/tmp/shots/mid-A.png' }); console.log('hand bottom', await A.evaluate(() => [document.querySelector('.hand .card').getBoundingClientRect().bottom, innerHeight])); await B.screenshot({ path: '/tmp/shots/mid-B.png' }); }
  if (n > 30 && !shot2) { shot2 = true; await A.bringToFront(); await A.setViewport({ width: 1280, height: 860 }); await sleep(300); await A.screenshot({ path: '/tmp/shots/desktop-mid.png' }); await A.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await sleep(200); }
  await sleep(100);
}
console.log('turns', n);
await sleep(500);
await A.screenshot({ path: '/tmp/shots/end-A.png' });
await B.screenshot({ path: '/tmp/shots/end-B.png' });
const sa = await A.$$eval('.score-table tr.sum td', (t) => t.map((x) => x.textContent));
const sb = await B.$$eval('.score-table tr.sum td', (t) => t.map((x) => x.textContent));
console.log('A', sa, 'B', sb);
// следующий раунд
await B.bringToFront();
await B.evaluate(() => [...document.querySelectorAll('.modal .btn')].find((x) => x.textContent === 'Следующий раунд').click());
await sleep(800);
console.log('A round:', await A.$eval('.round', (e) => e.textContent));
await A.setViewport({ width: 1280, height: 860 }); await sleep(300);
await A.screenshot({ path: '/tmp/shots/desktop.png' });
await A.goto('http://localhost:8765/?demo#/'); await sleep(500);
await A.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true });
await A.screenshot({ path: '/tmp/shots/home.png' });
await b.close();
