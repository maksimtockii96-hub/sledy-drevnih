-- «Следы древних»: разбор матча (шансы и мастерство).
-- Вставьте весь файл в Supabase → SQL Editor → New query и нажмите Run. Повторный запуск безопасен.

alter table public.match_results add column if not exists analysis jsonb;

-- Раздачи только что законченного матча: отдаются игрокам этой партии и только когда матч окончен,
-- поэтому во время игры их не увидеть
create or replace function public.match_deals(p_game uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare g public.games; d jsonb; n int;
begin
  select * into g from public.games where id = p_game and auth.uid() in (host, guest);
  if not found or g.state->>'phase' is distinct from 'matchEnd' then return null; end if;
  select deals into d from public.game_logs where game_id = p_game;
  if d is null then return null; end if;
  n := jsonb_array_length(d);
  if n < 3 then return null; end if;
  return jsonb_build_array(d->(n - 3), d->(n - 2), d->(n - 1));
end $$;

-- Итог разбора сохраняется к матчу (один раз), чтобы его видели оба и он попал в статистику
create or replace function public.save_analysis(p_key text, p_match_no int, p_analysis jsonb)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if p_analysis is null or length(p_analysis::text) > 8000 then return; end if;
  update public.match_results set analysis = p_analysis
   where game_key = p_key and match_no = p_match_no and auth.uid() in (p1, p2) and finished and analysis is null;
end $$;

revoke all on function public.match_deals(uuid) from public, anon;
revoke all on function public.save_analysis(text, int, jsonb) from public, anon;
grant execute on function public.match_deals(uuid) to authenticated;
grant execute on function public.save_analysis(text, int, jsonb) to authenticated;
