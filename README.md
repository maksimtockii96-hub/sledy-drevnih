# Следы древних

Карточная игра об экспедициях на двоих. Работает в браузере на ПК и телефоне, ставится на телефон как приложение («Добавить на главный экран»).

## Как устроено
- `src/` — исходники: `rules.js` (правила и подсчёт очков), `app.js` (интерфейс), `net.js` (вход по почте и синхронизация через Supabase), `art.js` (рисунки карт), `style.css`.
- `src/config.js` — адрес и публичный ключ проекта Supabase. Если они пустые, игра работает в демо-режиме (только в одном браузере).
- `supabase/setup.sql` — настройка базы: вставить в Supabase → SQL Editor и нажать Run.
- `build.mjs` — сборка в папку `dist/` (`npm install`, затем `node build.mjs`).
- `.github/workflows/pages.yml` — автоматическая публикация на GitHub Pages при каждом изменении.

## Настройки Supabase
1. SQL Editor: выполнить `supabase/setup.sql`.
2. Authentication → URL Configuration: в Site URL и Redirect URLs указать адрес сайта на GitHub Pages.
3. Authentication → Providers → Email: включено, подтверждение почты включено.
