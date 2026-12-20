-- «Следы древних»: чат в комнате. Вставьте в SQL Editor и нажмите Run. Повторный запуск безопасен.
create table if not exists public.messages (
  id bigint generated always as identity primary key,
  game_id uuid not null references public.games(id) on delete cascade,
  author uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text,
  body text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now()
);
create index if not exists messages_game_idx on public.messages (game_id, id);
alter table public.messages enable row level security;

drop policy if exists "players read chat" on public.messages;
create policy "players read chat" on public.messages for select to authenticated
  using (exists (select 1 from public.games g where g.id = game_id and auth.uid() in (g.host, g.guest)));

drop policy if exists "players write chat" on public.messages;
create policy "players write chat" on public.messages for insert to authenticated
  with check (author = auth.uid() and exists (select 1 from public.games g where g.id = game_id and auth.uid() in (g.host, g.guest)));

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'messages') then
    alter publication supabase_realtime add table public.messages;
  end if;
end $$;
