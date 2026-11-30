-- =====================================================================
-- Pinkus Sync · Supabase-Schema
-- Einmal im Supabase-Dashboard unter „SQL Editor“ ausführen (wiederholbar).
--
-- Prinzip: Die Tablets schicken unveränderliche Ereignisse; der Server gibt jedem
-- eine fortlaufende Nummer (seq) und meldet „es gibt Neues“ per Realtime.
-- Die Tabellen liegen im Schema „pinkus“, das die öffentliche API NICHT zeigt.
-- Zugriff nur über drei Funktionen, die ein Geräte-Token prüfen:
--   pinkus_pair  – Tablet mit Kopplungscode anmelden, liefert ein Geräte-Token
--   pinkus_push  – Ereignisse hochladen (idempotent über die Ereignis-ID)
--   pinkus_pull  – Ereignisse ab einer Nummer abholen
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

create schema if not exists pinkus;
revoke all on schema pinkus from public;

-- ---------- Tabellen ----------
create table if not exists pinkus.settings (
  id           boolean primary key default true check (id),
  pairing_hash text,                                  -- bcrypt-Hash des Kopplungscodes
  updated_at   timestamptz not null default now()
);
insert into pinkus.settings (id) values (true) on conflict do nothing;

create table if not exists pinkus.devices (
  id         uuid primary key default gen_random_uuid(),
  kasse      text not null check (kasse in ('wn1', 'wn2', 'kerle', 'kaffee')),
  name       text not null default '',
  token_hash text not null unique,                    -- nur der SHA-256-Hash, nie das Token selbst
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  last_seen  timestamptz
);

create table if not exists pinkus.events (
  seq         bigint generated always as identity primary key,
  id          text not null unique check (length(id) between 8 and 64),
  type        text not null check (type in ('sale', 'storno', 'line', 'allDone', 'served', 'setting',
                                            'drawerMove', 'drawerCount', 'drawerClose', 'zClose', 'dayOpen')),
  dev         text not null check (dev in ('wn1', 'wn2', 'kerle', 'kaffee')),
  usr         text,
  ts          bigint not null,                        -- Gerätezeit in ms
  src         text,
  data        jsonb not null default '{}'::jsonb,
  device_id   uuid not null references pinkus.devices (id),
  received_at timestamptz not null default now()
);
create index if not exists events_day_open on pinkus.events (seq) where type = 'dayOpen';
create index if not exists events_receipts on pinkus.events (dev) where type in ('sale', 'storno');

-- Belege sind unveränderlich (GoBD): kein UPDATE, kein DELETE auf Ereignisse
create or replace function pinkus.forbid_change() returns trigger
language plpgsql as $$
begin
  raise exception 'Ereignisse sind unveränderlich' using errcode = '42501';
end $$;
drop trigger if exists events_immutable on pinkus.events;
create trigger events_immutable before update or delete on pinkus.events
  for each row execute function pinkus.forbid_change();

-- Neue Ereignisse per Realtime-Broadcast ankündigen. Es geht nur die Nummer raus, keine Daten:
-- die Tablets holen den Inhalt danach mit ihrem Token über pinkus_pull.
create or replace function pinkus.announce() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from new_rows) then
    return null; -- wiederholter Upload ohne neue Zeilen: nichts anzukündigen
  end if;
  begin
    perform realtime.send(jsonb_build_object('seq', (select max(seq) from new_rows)), 'neu', 'pinkus', false);
  exception when others then
    null; -- Realtime nicht verfügbar: die Tablets fragen ohnehin regelmäßig nach
  end;
  return null;
end $$;
drop trigger if exists events_announce on pinkus.events;
create trigger events_announce after insert on pinkus.events
  referencing new table as new_rows for each statement execute function pinkus.announce();

-- ---------- Hilfsfunktionen (nicht öffentlich) ----------
create or replace function pinkus.device_for(p_token text) returns pinkus.devices
language plpgsql set search_path = '' as $$
declare
  d pinkus.devices;
begin
  select * into d from pinkus.devices
   where token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex') and active;
  if not found then
    raise exception 'Gerät nicht gekoppelt oder gesperrt' using errcode = '28000';
  end if;
  update pinkus.devices set last_seen = now() where id = d.id;
  return d;
end $$;

-- Kopplungscode setzen/ändern (im SQL Editor): select pinkus.set_pairing_code('langer-geheimer-code');
create or replace function pinkus.set_pairing_code(p_code text) returns void
language plpgsql set search_path = '' as $$
begin
  if length(coalesce(p_code, '')) < 8 then
    raise exception 'Der Kopplungscode braucht mindestens 8 Zeichen';
  end if;
  update pinkus.settings
     set pairing_hash = extensions.crypt(p_code, extensions.gen_salt('bf', 10)), updated_at = now()
   where id;
end $$;

-- ---------- Öffentliche API (RPC) ----------
create or replace function public.pinkus_pair(p_code text, p_kasse text, p_name text default '')
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  h   text;
  tok text;
begin
  select pairing_hash into h from pinkus.settings where id;
  if h is null then
    raise exception 'Auf dem Server ist noch kein Kopplungscode gesetzt' using errcode = '28000';
  end if;
  perform pg_sleep(0.4); -- bremst das Durchprobieren von Codes
  if extensions.crypt(coalesce(p_code, ''), h) <> h then
    raise exception 'Kopplungscode falsch' using errcode = '28000';
  end if;
  if p_kasse not in ('wn1', 'wn2', 'kerle', 'kaffee') then
    raise exception 'Unbekannte Kasse' using errcode = '22023';
  end if;
  tok := encode(extensions.gen_random_bytes(32), 'hex');
  insert into pinkus.devices (kasse, name, token_hash)
  values (p_kasse, left(coalesce(p_name, ''), 60), encode(extensions.digest(tok, 'sha256'), 'hex'));
  return jsonb_build_object('token', tok, 'kasse', p_kasse);
end $$;

create or replace function public.pinkus_push(p_token text, p_events jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d   pinkus.devices;
  ids text[];
begin
  d := pinkus.device_for(p_token);
  if jsonb_typeof(p_events) is distinct from 'array' or jsonb_array_length(p_events) > 500 then
    raise exception 'Ungültige Ereignisliste' using errcode = '22023';
  end if;
  -- Ein Tablet bucht nur als seine eigene Kasse. So bleiben Belegnummern pro Kasse eindeutig.
  if exists (select 1 from jsonb_array_elements(p_events) e where e ->> 'dev' is distinct from d.kasse) then
    raise exception 'Ereignis gehört nicht zur Kasse dieses Geräts' using errcode = '42501';
  end if;
  if exists (select 1 from jsonb_array_elements(p_events) e
              where e ->> 'type' not in ('sale', 'storno', 'line', 'allDone', 'served', 'setting',
                                         'drawerMove', 'drawerCount', 'drawerClose', 'zClose', 'dayOpen')
                 or coalesce(e ->> 'ts', '') !~ '^[0-9]{10,15}$') then
    raise exception 'Unbekannter Ereignistyp oder ungültige Zeit (App aktualisieren?)' using errcode = '22023';
  end if;

  insert into pinkus.events (id, type, dev, usr, ts, src, data, device_id)
  select e ->> 'id', e ->> 'type', e ->> 'dev', e ->> 'user', (e ->> 'ts')::bigint, e ->> 'src',
         coalesce(e -> 'data', '{}'::jsonb), d.id
    from jsonb_array_elements(p_events) e
   order by (e ->> 'ts')::bigint
  on conflict (id) do nothing;                         -- Wiederholte Uploads sind harmlos

  select array_agg(e ->> 'id') into ids from jsonb_array_elements(p_events) e;
  return coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'seq', x.seq))
                     from pinkus.events x where x.id = any (ids)), '[]'::jsonb);
end $$;

create or replace function public.pinkus_pull(p_token text, p_since bigint default 0, p_limit integer default 1000)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d        pinkus.devices;
  v_from   bigint := greatest(coalesce(p_since, 0), 0);
  v_limit  integer := least(greatest(coalesce(p_limit, 1000), 1), 5000);
  v_count  jsonb := null;
  v_events jsonb;
begin
  d := pinkus.device_for(p_token);
  if v_from = 0 then
    -- Erster Abruf eines Tablets: nur der laufende Abend (ab dem letzten „Neuer Abend“),
    -- dazu die letzten Belegnummern aller Kassen, damit die Nummerierung lückenlos weiterläuft.
    select coalesce(max(seq) - 1, 0) into v_from from pinkus.events where type = 'dayOpen';
    select coalesce(jsonb_object_agg(dev, n), '{}'::jsonb) into v_count
      from (select dev, max((data ->> 'n')::int) as n
              from pinkus.events where type in ('sale', 'storno') group by dev) c;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'type', type, 'dev', dev, 'user', usr, 'ts', ts,
                                               'src', src, 'data', data, 'seq', seq) order by seq), '[]'::jsonb)
    into v_events
    from (select * from pinkus.events where seq > v_from order by seq limit v_limit) x;

  return jsonb_build_object('events', v_events, 'counters', v_count,
                            'more', jsonb_array_length(v_events) = v_limit);
end $$;

-- ---------- Prüfansicht ----------
-- Doppelt vergebene Belegnummern (darf nie vorkommen). Im SQL Editor: select * from pinkus.receipt_number_conflicts;
-- Bewusst keine Sperre per Unique-Index: ein gedruckter Beleg muss gespeichert werden, ein Konflikt wird geprüft.
create or replace view pinkus.receipt_number_conflicts as
select dev, (data ->> 'n')::int as n, count(*) as anzahl, array_agg(seq order by seq) as seqs
  from pinkus.events
 where type in ('sale', 'storno')
 group by dev, (data ->> 'n')::int
having count(*) > 1;

-- ---------- Rechte ----------
revoke all on all tables in schema pinkus from public;
revoke execute on all functions in schema pinkus from public;
revoke execute on function public.pinkus_pair(text, text, text) from public;
revoke execute on function public.pinkus_push(text, jsonb) from public;
revoke execute on function public.pinkus_pull(text, bigint, integer) from public;
grant execute on function public.pinkus_pair(text, text, text) to anon, authenticated;
grant execute on function public.pinkus_push(text, jsonb) to anon, authenticated;
grant execute on function public.pinkus_pull(text, bigint, integer) to anon, authenticated;

-- =====================================================================
-- Nach dem Ausführen einmalig den Kopplungscode setzen (mind. 8 Zeichen):
--   select pinkus.set_pairing_code('hier-einen-langen-code');
-- Ein Tablet sperren:
--   update pinkus.devices set active = false where name = 'Kerle-iPad';
-- =====================================================================
