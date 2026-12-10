-- Organizador de torneios: tabelas e regras de acesso
-- Cole tudo no SQL Editor do Supabase e clique em Run.

-- Perfis: um por conta. O código é o ID do jogador.
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  nick text not null check (char_length(nick) between 1 and 40),
  code text unique,
  is_admin boolean not null default false,
  created_at timestamptz not null default now()
);

-- Organizador? (usado nas regras)
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false)
$$;

-- Ao criar perfil: gera o ID de jogador e torna organizador a primeira conta criada.
create or replace function public.profile_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  new.id := auth.uid();
  loop
    c := lpad((floor(random() * 1000000))::int::text, 6, '0');
    exit when not exists (select 1 from public.profiles where code = c);
  end loop;
  new.code := c;
  new.is_admin := not exists (select 1 from public.profiles where is_admin);
  return new;
end $$;
drop trigger if exists profile_before_insert on public.profiles;
create trigger profile_before_insert before insert on public.profiles
  for each row execute function public.profile_before_insert();

-- Jogador só muda o próprio apelido; ID e papel de organizador ficam travados.
create or replace function public.profile_before_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.id := old.id;
  new.code := old.code;
  if not public.is_admin() then new.is_admin := old.is_admin; end if;
  return new;
end $$;
drop trigger if exists profile_before_update on public.profiles;
create trigger profile_before_update before update on public.profiles
  for each row execute function public.profile_before_update();

-- Eventos: o estado inteiro do torneio fica em "data". Só o organizador escreve.
create table if not exists public.events (
  id text primary key,
  data jsonb not null,
  starts_at timestamptz,
  updated_at timestamptz not null default now()
);

-- Inscrições: cada jogador inscreve a si mesmo enquanto o evento aceita inscrições.
create table if not exists public.registrations (
  event_id text not null references public.events(id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (event_id, user_id)
);

-- Reportes de resultado: só de quem está inscrito no evento.
create table if not exists public.reports (
  event_id text not null references public.events(id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  key text not null check (char_length(key) <= 80),
  value text not null check (value in ('W', 'L', 'D')),
  updated_at timestamptz not null default now(),
  primary key (event_id, user_id, key)
);

create or replace function public.event_open(eid text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.events where id = eid and data->>'status' in ('reg', 'swiss'))
$$;
create or replace function public.event_running(eid text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.events where id = eid and data->>'status' in ('swiss', 'playoff'))
$$;
create or replace function public.is_registered(eid text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.registrations where event_id = eid and user_id = auth.uid())
$$;

alter table public.profiles enable row level security;
alter table public.events enable row level security;
alter table public.registrations enable row level security;
alter table public.reports enable row level security;

drop policy if exists "ler perfis" on public.profiles;
drop policy if exists "criar meu perfil" on public.profiles;
drop policy if exists "editar meu perfil" on public.profiles;
create policy "ler perfis" on public.profiles for select using (true);
create policy "criar meu perfil" on public.profiles for insert to authenticated with check (id = auth.uid());
create policy "editar meu perfil" on public.profiles for update to authenticated using (id = auth.uid() or public.is_admin());

drop policy if exists "ler eventos" on public.events;
drop policy if exists "organizador escreve eventos" on public.events;
create policy "ler eventos" on public.events for select using (true);
create policy "organizador escreve eventos" on public.events for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "ler inscricoes" on public.registrations;
drop policy if exists "me inscrever" on public.registrations;
drop policy if exists "cancelar inscricao" on public.registrations;
create policy "ler inscricoes" on public.registrations for select using (true);
create policy "me inscrever" on public.registrations for insert to authenticated
  with check ((user_id = auth.uid() and public.event_open(event_id)) or public.is_admin());
create policy "cancelar inscricao" on public.registrations for delete to authenticated
  using ((user_id = auth.uid() and public.event_open(event_id)) or public.is_admin());

drop policy if exists "ler reportes" on public.reports;
drop policy if exists "reportar" on public.reports;
drop policy if exists "corrigir reporte" on public.reports;
drop policy if exists "apagar reporte" on public.reports;
create policy "ler reportes" on public.reports for select using (true);
create policy "reportar" on public.reports for insert to authenticated
  with check (user_id = auth.uid() and public.is_registered(event_id) and public.event_running(event_id));
create policy "corrigir reporte" on public.reports for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.is_registered(event_id) and public.event_running(event_id));
create policy "apagar reporte" on public.reports for delete to authenticated
  using ((user_id = auth.uid() and public.event_running(event_id)) or public.is_admin());

-- Atualização ao vivo
do $$ begin
  begin alter publication supabase_realtime add table public.events; exception when others then null; end;
  begin alter publication supabase_realtime add table public.registrations; exception when others then null; end;
  begin alter publication supabase_realtime add table public.reports; exception when others then null; end;
  begin alter publication supabase_realtime add table public.profiles; exception when others then null; end;
end $$;
