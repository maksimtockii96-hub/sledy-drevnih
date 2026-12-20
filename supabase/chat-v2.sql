-- «Следы древних»: чат с ответами и реакциями. Полная версия, включает chat.sql.
-- Вставьте в Supabase → SQL Editor → New query и нажмите Run. Повторный запуск безопасен.
create table if not exists public.messages (
  id bigint generated always as identity primary key,
  game_id uuid not null references public.games(id) on delete cascade,
  author uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text,
  body text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now()
);
alter table public.messages add column if not exists reply_to bigint references public.messages(id) on delete set null;
alter table public.messages add column if not exists reactions jsonb not null default '{}'::jsonb;
create index if not exists messages_game_idx on public.messages (game_id, id);
alter table public.messages enable row level security;

drop policy if exists "players read chat" on public.messages;
create policy "players read chat" on public.messages for select to authenticated
  using (exists (select 1 from public.games g where g.id = game_id and auth.uid() in (g.host, g.guest)));

drop policy if exists "players write chat" on public.messages;
create policy "players write chat" on public.messages for insert to authenticated
  with check (author = auth.uid() and reactions = '{}'::jsonb
    and exists (select 1 from public.games g where g.id = game_id and auth.uid() in (g.host, g.guest)));

-- Поставить или снять реакцию (только участники партии, только из списка)
create or replace function public.toggle_reaction(p_id bigint, p_emoji text)
returns public.messages
language plpgsql security definer set search_path = public
as $$
declare m public.messages; uid text := auth.uid()::text; arr jsonb;
begin
  if p_emoji not in ('👍','❤️','😂','😮','😢','🔥') then raise exception 'Нет такой реакции'; end if;
  select * into m from public.messages where id = p_id for update;
  if not found then raise exception 'Сообщение не найдено'; end if;
  if not exists (select 1 from public.games g where g.id = m.game_id and auth.uid() in (g.host, g.guest)) then
    raise exception 'Нет доступа';
  end if;
  arr := coalesce(m.reactions -> p_emoji, '[]'::jsonb);
  if arr ? uid then
    select coalesce(jsonb_agg(x), '[]'::jsonb) into arr from jsonb_array_elements_text(arr) x where x <> uid;
  else
    arr := arr || to_jsonb(uid);
  end if;
  if jsonb_array_length(arr) = 0 then
    update public.messages set reactions = reactions - p_emoji where id = p_id returning * into m;
  else
    update public.messages set reactions = jsonb_set(reactions, array[p_emoji], arr) where id = p_id returning * into m;
  end if;
  return m;
end $$;
revoke all on function public.toggle_reaction(bigint, text) from public, anon;
grant execute on function public.toggle_reaction(bigint, text) to authenticated;

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'messages') then
    alter publication supabase_realtime add table public.messages;
  end if;
end $$;
