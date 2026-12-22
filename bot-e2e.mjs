import puppeteer from 'puppeteer-core';
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'], headless: 'new' });
const A = await b.newPage();
A.on('pageerror', (e) => console.log('ERR', e.message));
await A.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const sl = (ms) => new Promise((r) => setTimeout(r, ms));
await A.goto('http://localhost:8765/?demo'); await sl(300);
await A.evaluate(() => [...document.querySelectorAll('.tab')][1].click());
await A.type('input[type=text]', 'Макс'); await A.$eval('input[type=email]', (x) => { x.value = ''; }); await A.type('input[type=email]', 'bot@x.ru'); await A.type('input[type=password]', 'secret1');
await A.click('button[type=submit]'); await sl(500);
await A.screenshot({ path: '/tmp/shots/home-bot.png' });
await A.evaluate(() => [...document.querySelectorAll('button')].find((x) => x.textContent.includes('с ботом')).click()); await sl(600);
let turns = 0, shot = false;
for (let i = 0; i < 600; i++) {
  if (await A.$('.modal .score-table')) break;
  const r = await A.evaluate(async () => {
    const sl = (ms) => new Promise((r) => setTimeout(r, ms));
    const hint = document.querySelector('.hint-bar')?.textContent || '';
    if (hint.startsWith('Твой ход')) {
      const cards = [...document.querySelectorAll('.hand .card')];
      cards[Math.floor(Math.random() * cards.length)].click(); await sl(50);
      const btns = [...document.querySelectorAll('.actions .btn')];
      if (!btns[0].disabled && Math.random() < .6) btns[0].click(); else btns[1].click();
      await sl(150);
    }
    const t = [...document.querySelectorAll('.board .target, .deck.target')];
    if ((document.querySelector('.hint-bar')?.textContent || '').startsWith('Теперь возьми') && t.length) { t[t.length - 1].click(); return 'ok'; }
    return 'wait';
  });
  if (r === 'ok') turns++;
  if (turns === 12 && !shot) { shot = true; await sl(2500); await A.screenshot({ path: '/tmp/shots/bot-game.png' }); }
  await sl(300);
}
console.log('my turns', turns);
console.log(await A.$$eval('.score-table tr.sum td', (t) => t.map((x) => x.textContent)));
await A.screenshot({ path: '/tmp/shots/bot-end.png' });
await A.evaluate(() => [...document.querySelectorAll('.modal .btn')].find((x) => x.textContent === 'Следующий раунд').click());
await sl(4000);
console.log('round:', await A.$eval('.round', (e) => e.textContent), 'hint:', await A.$eval('.hint-bar', (e) => e.textContent).catch(() => '-'));
await A.goto('http://localhost:8765/?demo#/'); await sl(600);
console.log('list:', await A.$$eval('.game-item', (t) => t.map((x) => x.textContent)));
await b.close();
