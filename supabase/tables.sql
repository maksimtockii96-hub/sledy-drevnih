-- «Следы древних»: итоговые столы раундов для просмотра прошедших матчей.
-- Вставьте весь текст в Supabase -> SQL Editor -> New query и нажмите Run. Повторный запуск безопасен.

alter table public.match_results add column if not exists tables jsonb not null default '{}'::jsonb;

create or replace function public.save_table(p_key text, p_match_no int, p_round int, p_exp jsonb)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if p_exp is null or p_round < 1 or p_round > 3 or length(p_exp::text) > 4000 then return; end if;
  update public.match_results
     set tables = tables || jsonb_build_object(p_round::text, p_exp)
   where game_key = p_key and match_no = p_match_no and auth.uid() in (p1, p2)
     and not (tables ? p_round::text);
end $$;

revoke all on function public.save_table(text, int, int, jsonb) from public, anon;
grant execute on function public.save_table(text, int, int, jsonb) to authenticated;
