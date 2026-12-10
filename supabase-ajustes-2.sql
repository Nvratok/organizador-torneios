-- FAB, rodada!: tira as funções de apoio das regras do schema público.
-- O Supabase avisa que funções SECURITY DEFINER no schema "public" podem ser chamadas pela API.
-- Aqui elas vão para um schema "private", que a API não expõe; as regras continuam iguais.
-- Cole tudo no SQL Editor e clique em Run. Pode rodar mais de uma vez.

create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

create or replace function private.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false)
$$;
create or replace function private.event_open(eid text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.events where id = eid and data->>'status' in ('reg', 'swiss'))
$$;
create or replace function private.event_running(eid text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.events where id = eid and data->>'status' in ('swiss', 'playoff'))
$$;
create or replace function private.is_registered(eid text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.registrations where event_id = eid and user_id = auth.uid())
$$;
revoke execute on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated;

create or replace function public.profile_before_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.id := old.id;
  new.code := old.code;
  if not private.is_admin() then new.is_admin := old.is_admin; end if;
  return new;
end $$;
revoke execute on function public.profile_before_update() from public, anon, authenticated;

drop policy if exists "editar meu perfil" on public.profiles;
create policy "editar meu perfil" on public.profiles for update to authenticated
  using (id = (select auth.uid()) or (select private.is_admin()));

drop policy if exists "organizador escreve eventos" on public.events;
drop policy if exists "organizador cria eventos" on public.events;
drop policy if exists "organizador altera eventos" on public.events;
drop policy if exists "organizador apaga eventos" on public.events;
create policy "organizador cria eventos" on public.events for insert to authenticated with check ((select private.is_admin()));
create policy "organizador altera eventos" on public.events for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));
create policy "organizador apaga eventos" on public.events for delete to authenticated using ((select private.is_admin()));

drop policy if exists "me inscrever" on public.registrations;
drop policy if exists "cancelar inscricao" on public.registrations;
create policy "me inscrever" on public.registrations for insert to authenticated
  with check ((user_id = (select auth.uid()) and private.event_open(event_id)) or (select private.is_admin()));
create policy "cancelar inscricao" on public.registrations for delete to authenticated
  using ((user_id = (select auth.uid()) and private.event_open(event_id)) or (select private.is_admin()));

drop policy if exists "reportar" on public.reports;
drop policy if exists "corrigir reporte" on public.reports;
drop policy if exists "apagar reporte" on public.reports;
create policy "reportar" on public.reports for insert to authenticated
  with check (user_id = (select auth.uid()) and private.is_registered(event_id) and private.event_running(event_id));
create policy "corrigir reporte" on public.reports for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and private.is_registered(event_id) and private.event_running(event_id));
create policy "apagar reporte" on public.reports for delete to authenticated
  using ((user_id = (select auth.uid()) and private.event_running(event_id)) or (select private.is_admin()));

drop function if exists public.is_admin();
drop function if exists public.event_open(text);
drop function if exists public.event_running(text);
drop function if exists public.is_registered(text);
