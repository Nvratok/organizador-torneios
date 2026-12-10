-- FAB, rodada!: ajustes de segurança e desempenho apontados pelo Advisor do Supabase.
-- Cole tudo no SQL Editor e clique em Run. Pode rodar mais de uma vez.

-- 1) Desempenho: índices nas chaves estrangeiras de jogador.
create index if not exists registrations_user_id_idx on public.registrations(user_id);
create index if not exists reports_user_id_idx on public.reports(user_id);

-- 2) Segurança: as funções de apoio não precisam ficar abertas para visitantes sem login.
revoke execute on function public.is_admin() from public, anon;
revoke execute on function public.event_open(text) from public, anon;
revoke execute on function public.event_running(text) from public, anon;
revoke execute on function public.is_registered(text) from public, anon;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.event_open(text) to authenticated;
grant execute on function public.event_running(text) to authenticated;
grant execute on function public.is_registered(text) to authenticated;
-- funções de gatilho não são chamadas pela API
revoke execute on function public.profile_before_insert() from public, anon, authenticated;
revoke execute on function public.profile_before_update() from public, anon, authenticated;

-- 3) Desempenho: regras reescritas com (select auth.uid()), avaliado uma vez por consulta,
--    e sem regras sobrepostas para a mesma ação.
drop policy if exists "criar meu perfil" on public.profiles;
drop policy if exists "editar meu perfil" on public.profiles;
create policy "criar meu perfil" on public.profiles for insert to authenticated
  with check (id = (select auth.uid()));
create policy "editar meu perfil" on public.profiles for update to authenticated
  using (id = (select auth.uid()) or (select public.is_admin()));

drop policy if exists "organizador escreve eventos" on public.events;
drop policy if exists "organizador cria eventos" on public.events;
drop policy if exists "organizador altera eventos" on public.events;
drop policy if exists "organizador apaga eventos" on public.events;
create policy "organizador cria eventos" on public.events for insert to authenticated with check ((select public.is_admin()));
create policy "organizador altera eventos" on public.events for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "organizador apaga eventos" on public.events for delete to authenticated using ((select public.is_admin()));

drop policy if exists "me inscrever" on public.registrations;
drop policy if exists "cancelar inscricao" on public.registrations;
create policy "me inscrever" on public.registrations for insert to authenticated
  with check ((user_id = (select auth.uid()) and public.event_open(event_id)) or (select public.is_admin()));
create policy "cancelar inscricao" on public.registrations for delete to authenticated
  using ((user_id = (select auth.uid()) and public.event_open(event_id)) or (select public.is_admin()));

drop policy if exists "reportar" on public.reports;
drop policy if exists "corrigir reporte" on public.reports;
drop policy if exists "apagar reporte" on public.reports;
create policy "reportar" on public.reports for insert to authenticated
  with check (user_id = (select auth.uid()) and public.is_registered(event_id) and public.event_running(event_id));
create policy "corrigir reporte" on public.reports for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and public.is_registered(event_id) and public.event_running(event_id));
create policy "apagar reporte" on public.reports for delete to authenticated
  using ((user_id = (select auth.uid()) and public.event_running(event_id)) or (select public.is_admin()));
