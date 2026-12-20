-- «Следы древних»: настройка базы Supabase.
-- Вставьте весь файл в Supabase → SQL Editor → New query и нажмите Run. Повторный запуск безопасен.

create table if not exists public.games (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  host uuid not null references auth.users(id) on delete cascade,
  guest uuid references auth.users(id) on delete set null,
  host_name text,
  guest_name text,
  state jsonb not null,
  version int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.games enable row level security;

drop policy if exists "players read" on public.games;
create policy "players read" on public.games
  for select to authenticated using (auth.uid() = host or auth.uid() = guest);

drop policy if exists "host creates" on public.games;
create policy "host creates" on public.games
  for insert to authenticated with check (auth.uid() = host and guest is null and version = 0);

-- Прямых UPDATE/DELETE нет: только через функции ниже.

create or replace function public.join_game(p_code text, p_name text)
returns public.games
language plpgsql security definer set search_path = public
as $$
declare g public.games;
begin
  if auth.uid() is null then raise exception 'Нужно войти'; end if;
  select * into g from public.games where code = upper(trim(p_code)) for update;
  if not found then raise exception 'Комната не найдена'; end if;
  if g.host = auth.uid() or g.guest = auth.uid() then return g; end if;
  if g.guest is not null then raise exception 'В комнате уже два игрока'; end if;
  update public.games set guest = auth.uid(), guest_name = left(p_name, 20), updated_at = now()
    where id = g.id returning * into g;
  return g;
end $$;

create or replace function public.save_state(p_id uuid, p_state jsonb, p_version int)
returns public.games
language plpgsql security definer set search_path = public
as $$
declare g public.games;
begin
  update public.games
     set state = p_state, version = version + 1, updated_at = now()
   where id = p_id and version = p_version and auth.uid() in (host, guest)
  returning * into g;
  if not found then raise exception 'conflict'; end if;
  return g;
end $$;

create or replace function public.leave_game(p_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  delete from public.games where id = p_id and auth.uid() in (host, guest);
end $$;

revoke all on function public.join_game(text, text) from public, anon;
revoke all on function public.save_state(uuid, jsonb, int) from public, anon;
revoke all on function public.leave_game(uuid) from public, anon;
grant execute on function public.join_game(text, text) to authenticated;
grant execute on function public.save_state(uuid, jsonb, int) to authenticated;
grant execute on function public.leave_game(uuid) to authenticated;

-- Мгновенные обновления ходов
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'games') then
    alter publication supabase_realtime add table public.games;
  end if;
end $$;
