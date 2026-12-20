import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist');
await build({ entryPoints: ['src/app.js'], bundle: true, minify: true, format: 'esm', target: 'es2020', outfile: 'dist/app.js', legalComments: 'none' });
for (const f of ['index.html', 'style.css', 'manifest.webmanifest', 'sw.js', 'icon.svg', 'icon-192.png', 'icon-512.png']) cpSync('src/' + f, 'dist/' + f);
console.log('ok');
