import puppeteer from 'puppeteer-core';
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'], headless: 'new', protocolTimeout: 15000 });
const A = await b.newPage();
A.on('pageerror', (e) => console.log('PAGEERR', e.message)); A.on('console', (m) => console.log('CONSOLE', m.type(), m.text()));
console.log('goto'); await A.goto('http://localhost:8765/?demo', { timeout: 10000 }); console.log('loaded');
await new Promise(r=>setTimeout(r,500));
console.log(await A.evaluate(() => document.body.innerText.slice(0,200)));
await b.close();
