-- «Следы древних»: голосовые сообщения в чате.
-- Вставьте весь файл в Supabase → SQL Editor → New query и нажмите Run. Повторный запуск безопасен.

alter table public.messages add column if not exists audio text;

-- Закрытое хранилище для записей
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('voice', 'voice', false, 2000000, array['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/mpeg', 'audio/aac', 'audio/x-m4a'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- Записывать и слушать могут только два игрока своей партии (папка = id партии)
drop policy if exists "voice players write" on storage.objects;
create policy "voice players write" on storage.objects for insert to authenticated
  with check (bucket_id = 'voice' and exists (
    select 1 from public.games g where g.id::text = (storage.foldername(name))[1] and auth.uid() in (g.host, g.guest)));

drop policy if exists "voice players read" on storage.objects;
create policy "voice players read" on storage.objects for select to authenticated
  using (bucket_id = 'voice' and exists (
    select 1 from public.games g where g.id::text = (storage.foldername(name))[1] and auth.uid() in (g.host, g.guest)));
