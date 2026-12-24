-- «Следы древних»: статистика партий.
-- Вставьте весь файл в Supabase → SQL Editor → New query и нажмите Run. Повторный запуск безопасен.

create table if not exists public.match_results (
  id bigserial primary key,
  game_key text not null,              -- партия с другом: её id; с ботом: номер записи
  match_no int not null,
  kind text not null check (kind in ('friend', 'bot')),
  p1 uuid references auth.users(id) on delete cascade,
  p2 uuid references auth.users(id) on delete set null,   -- у бота пусто
  p1_name text,
  p2_name text,
  rounds jsonb not null default '[]',  -- очки каждого раунда: [[p1, p2], …]
  score1 int not null default 0,
  score2 int not null default 0,
  finished boolean not null default false,
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (game_key, match_no)
);

alter table public.match_results enable row level security;

-- Каждый видит только свои матчи. Писать напрямую нельзя: только через функции ниже.
drop policy if exists "own results" on public.match_results;
create policy "own results" on public.match_results
  for select to authenticated using (auth.uid() = p1 or auth.uid() = p2);

-- Партия с другом: итоги берутся из самой партии на сервере, а не со слов игрока
create or replace function public.record_match(p_game uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare g public.games; rs jsonb; n int; s1 int := 0; s2 int := 0; i int;
begin
  select * into g from public.games where id = p_game and auth.uid() in (host, guest);
  if not found or g.guest is null then return; end if;
  rs := coalesce(g.state->'roundScores', '[]'::jsonb);
  n := jsonb_array_length(rs);
  if n = 0 then return; end if;
  for i in 0 .. n - 1 loop
    s1 := s1 + (rs->i->>0)::int; s2 := s2 + (rs->i->>1)::int;
  end loop;
  insert into public.match_results (game_key, match_no, kind, p1, p2, p1_name, p2_name, rounds, score1, score2, finished)
  values (g.id::text, coalesce((g.state->>'matchNo')::int, 1), 'friend', g.host, g.guest, g.host_name, g.guest_name,
          rs, s1, s2, g.state->>'phase' = 'matchEnd')
  on conflict (game_key, match_no) do update
    set rounds = excluded.rounds, score1 = excluded.score1, score2 = excluded.score2,
        finished = excluded.finished, p1_name = excluded.p1_name, p2_name = excluded.p2_name, updated_at = now()
    where jsonb_array_length(match_results.rounds) <= jsonb_array_length(excluded.rounds);
end $$;

-- Партия с ботом идёт на телефоне, поэтому итоги присылает сам игрок (только в свою статистику)
create or replace function public.record_bot_match(p_key text, p_match_no int, p_name text, p_rounds jsonb, p_finished boolean)
returns void
language plpgsql security definer set search_path = public
as $$
declare n int; s1 int := 0; s2 int := 0; i int;
begin
  if auth.uid() is null or p_key is null or length(p_key) > 64 then return; end if;
  if jsonb_typeof(p_rounds) <> 'array' then return; end if;
  n := jsonb_array_length(p_rounds);
  if n = 0 or n > 3 then return; end if;
  for i in 0 .. n - 1 loop
    s1 := s1 + (p_rounds->i->>0)::int; s2 := s2 + (p_rounds->i->>1)::int;
  end loop;
  insert into public.match_results (game_key, match_no, kind, p1, p2, p1_name, p2_name, rounds, score1, score2, finished)
  values (p_key, p_match_no, 'bot', auth.uid(), null, left(p_name, 20), 'Следопыт 🤖', p_rounds, s1, s2, coalesce(p_finished, false))
  on conflict (game_key, match_no) do update
    set rounds = excluded.rounds, score1 = excluded.score1, score2 = excluded.score2,
        finished = excluded.finished, updated_at = now()
    where match_results.p1 = auth.uid() and match_results.kind = 'bot'
      and jsonb_array_length(match_results.rounds) <= jsonb_array_length(excluded.rounds);
end $$;

revoke all on function public.record_match(uuid) from public, anon;
revoke all on function public.record_bot_match(text, int, text, jsonb, boolean) from public, anon;
grant execute on function public.record_match(uuid) to authenticated;
grant execute on function public.record_bot_match(text, int, text, jsonb, boolean) to authenticated;

-- Матчи, сыгранные до появления статистики (восстановлены по записям ходов с 22 декабря)
do $$
declare h uuid; gst uuid; hn text; gn text;
begin
  select host, guest, host_name, guest_name into h, gst, hn, gn from public.games where id = '48cf4524-4ec1-47d4-a891-c58cec203afd';
  if h is not null then
    insert into public.match_results (game_key, match_no, kind, p1, p2, p1_name, p2_name, rounds, score1, score2, finished, started_at, updated_at) values
      ('e9c695a2-ecab-4d86-9499-f7c04dcc06b5', 1, 'friend', h, gst, hn, gn, '[[44,22],[18,18],[14,48]]', 76, 88, true, '2026-12-22 19:00+00', '2026-12-22 19:00+00'),
      ('e9c695a2-ecab-4d86-9499-f7c04dcc06b5', 2, 'friend', h, gst, hn, gn, '[[94,89],[56,1],[19,57]]', 169, 147, true, '2026-12-22 19:00+00', '2026-12-22 19:00+00'),
      ('e9c695a2-ecab-4d86-9499-f7c04dcc06b5', 3, 'friend', h, gst, hn, gn, '[[40,30],[58,11],[35,55]]', 133, 96, true, '2026-12-22 19:00+00', '2026-12-22 19:00+00'),
      ('e9c695a2-ecab-4d86-9499-f7c04dcc06b5', 4, 'friend', h, gst, hn, gn, '[[32,57],[15,33],[7,15]]', 54, 105, true, '2026-12-22 20:00+00', '2026-12-22 20:00+00'),
      ('e9c695a2-ecab-4d86-9499-f7c04dcc06b5', 5, 'friend', h, gst, hn, gn, '[[27,68],[55,24],[56,40]]', 138, 132, true, '2026-12-22 20:00+00', '2026-12-22 20:00+00'),
      ('e9c695a2-ecab-4d86-9499-f7c04dcc06b5', 6, 'friend', h, gst, hn, gn, '[[42,3],[12,44],[35,50]]', 89, 97, true, '2026-12-22 20:20+00', '2026-12-22 20:20+00'),
      ('48cf4524-4ec1-47d4-a891-c58cec203afd', 1, 'friend', h, gst, hn, gn, '[[16,18],[31,29],[35,41]]', 82, 88, true, '2026-12-23 18:00+00', '2026-12-23 18:00+00'),
      ('48cf4524-4ec1-47d4-a891-c58cec203afd', 2, 'friend', h, gst, hn, gn, '[[27,10],[40,18],[2,10]]', 69, 38, true, '2026-12-23 18:30+00', '2026-12-23 18:30+00'),
      ('48cf4524-4ec1-47d4-a891-c58cec203afd', 3, 'friend', h, gst, hn, gn, '[[42,65],[8,61],[58,16]]', 108, 142, true, '2026-12-23 19:00+00', '2026-12-23 19:00+00'),
      ('48cf4524-4ec1-47d4-a891-c58cec203afd', 4, 'friend', h, gst, hn, gn, '[[18,76],[14,3],[-1,26]]', 31, 105, true, '2026-12-23 19:20+00', '2026-12-23 19:20+00'),
      ('48cf4524-4ec1-47d4-a891-c58cec203afd', 5, 'friend', h, gst, hn, gn, '[[54,26],[3,37],[61,19]]', 118, 82, true, '2026-12-23 19:49+00', '2026-12-23 19:49+00')
    on conflict (game_key, match_no) do nothing;
  end if;
  if to_regclass('public.bot_logs') is not null then
    insert into public.match_results (game_key, match_no, kind, p1, p2, p1_name, p2_name, rounds, score1, score2, finished, started_at, updated_at)
    select v.k, v.m, 'bot', b.user_id, null, b.name, 'Следопыт 🤖', v.r::jsonb, v.s1, v.s2, v.f, v.t::timestamptz, v.t::timestamptz
    from (values
      ('16901aab-15d1-4179-b548-717a477ed1ea', 1, '[[60,41],[64,23],[46,17]]', 170, 81, true, '2026-12-22 16:57+00'),
      ('3d51121f-3931-4bb8-8dc7-aea280d08f32', 1, '[[76,83],[75,59],[23,60]]', 174, 202, true, '2026-12-22 18:18+00'),
      ('79d871ef-4c2e-4049-a190-004bc592cae1', 1, '[[53,16],[73,5],[42,47]]', 168, 68, true, '2026-12-23 09:45+00'),
      ('79d871ef-4c2e-4049-a190-004bc592cae1', 2, '[[-14,26]]', -14, 26, false, '2026-12-23 09:51+00')
    ) as v(k, m, r, s1, s2, f, t)
    join public.bot_logs b on b.id::text = v.k
    on conflict (game_key, match_no) do nothing;
  end if;
end $$;
