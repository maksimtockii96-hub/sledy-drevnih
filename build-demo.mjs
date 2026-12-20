// Сборка одного файла demo.html для пробы без сервера (две вкладки в одном браузере).
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
const r = await build({ entryPoints: ['src/app.js'], bundle: true, minify: true, format: 'iife', target: 'es2020', write: false, define: { 'import.meta.url': '""', __BUILD__: '"dev"' } });
const js = r.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const css = readFileSync('src/style.css', 'utf8');
let html = readFileSync('src/index.html', 'utf8')
  .replace('<link rel="stylesheet" href="style.css">', `<style>${css}</style>`)
  .replace('<script src="app.js" type="module"></script>', `<script>${js}</script>`)
  .replace(/<link rel="manifest"[^>]*>\n?/, '');
writeFileSync('demo.html', html);
console.log('demo.html', html.length);
