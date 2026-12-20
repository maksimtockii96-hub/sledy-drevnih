import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist');
const version = Date.now().toString(36);
await build({ entryPoints: ['src/app.js'], bundle: true, minify: true, format: 'esm', target: 'es2020', outfile: 'dist/app.js', legalComments: 'none', define: { __BUILD__: JSON.stringify(version) } });
for (const f of ['style.css', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png']) cpSync('src/' + f, 'dist/' + f);
const hash = (f) => createHash('sha1').update(readFileSync('dist/' + f)).digest('hex').slice(0, 10);
// Ссылки с отпечатком, чтобы браузер не держал старую версию из кэша
const html = readFileSync('src/index.html', 'utf8')
  .replace('href="style.css"', `href="style.css?v=${hash('style.css')}"`)
  .replace('src="app.js"', `src="app.js?v=${hash('app.js')}"`);
writeFileSync('dist/index.html', html);
writeFileSync('dist/sw.js', readFileSync('src/sw.js', 'utf8').replace("'sledy-v1'", `'sledy-${version}'`));
writeFileSync('dist/version.json', JSON.stringify({ v: version }));
console.log('ok', version);
