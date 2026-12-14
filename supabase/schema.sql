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

-- ---------- Personal und PINs ----------
-- PINs werden nur als PBKDF2-SHA256-Hash (Salt, 100 000 Runden) gespeichert. Die gekoppelten Tablets
-- holen sich die Hashes mit ihrem Geräte-Token und prüfen die PIN lokal. So klappt die Anmeldung
-- auch ohne WLAN, und eine PIN-Änderung auf dem Server gilt beim nächsten Abgleich auf allen Tablets.
create table if not exists pinkus.staff (
  name       text primary key check (length(btrim(name)) between 1 and 40),
  pin_salt   bytea not null,
  pin_hash   bytea not null,
  iterations integer not null check (iterations >= 10000),
  active     boolean not null default true,
  updated_at timestamptz not null default now()
);

-- PBKDF2-HMAC-SHA256 nach RFC 8018 (ein Block, 32 Byte), identisch zu WebCrypto im Browser
create or replace function pinkus.pbkdf2_sha256(p_pw text, p_salt bytea, p_iter integer) returns bytea
language plpgsql immutable strict set search_path = '' as $$
declare
  k   bytea := convert_to(p_pw, 'UTF8');
  u   bytea;
  t   bit(256);
  out bytea := '\x0000000000000000000000000000000000000000000000000000000000000000'::bytea;
begin
  u := extensions.hmac(p_salt || '\x00000001'::bytea, k, 'sha256');
  t := ('x' || encode(u, 'hex'))::bit(256);
  for i in 2..p_iter loop
    u := extensions.hmac(u, k, 'sha256');
    t := t # ('x' || encode(u, 'hex'))::bit(256);
  end loop;
  for i in 0..31 loop
    out := set_byte(out, i, substring(t from i * 8 + 1 for 8)::integer);
  end loop;
  return out;
end $$;

-- Person anlegen oder PIN ändern (im SQL Editor): select pinkus.staff_set('Alex', '482915');
create or replace function pinkus.staff_set(p_name text, p_pin text) returns text
language plpgsql set search_path = '' as $$
declare
  v_name text := btrim(coalesce(p_name, ''));
  v_salt bytea := extensions.gen_random_bytes(16);
  v_iter integer := 100000;
begin
  if length(v_name) not between 1 and 40 then
    raise exception 'Der Name braucht 1 bis 40 Zeichen';
  end if;
  if coalesce(p_pin, '') !~ '^[0-9]{4,8}$' then
    raise exception 'Die PIN braucht 4 bis 8 Ziffern';
  end if;
  if p_pin ~ '^([0-9])\1+$' or p_pin in ('1234', '12345', '123456', '1234567', '12345678', '4321', '0123', '9876', '2580') then
    raise exception 'Diese PIN ist zu leicht zu erraten';
  end if;
  insert into pinkus.staff (name, pin_salt, pin_hash, iterations, active, updated_at)
  values (v_name, v_salt, pinkus.pbkdf2_sha256(p_pin, v_salt, v_iter), v_iter, true, now())
  on conflict (name) do update
    set pin_salt = excluded.pin_salt, pin_hash = excluded.pin_hash, iterations = excluded.iterations,
        active = true, updated_at = now();
  return 'PIN für ' || v_name || ' gespeichert';
end $$;

-- Person sperren (z. B. nach Ausscheiden): select pinkus.staff_disable('Alex');
-- Verkäufe dieser Person bleiben unverändert erhalten.
create or replace function pinkus.staff_disable(p_name text) returns text
language plpgsql set search_path = '' as $$
begin
  update pinkus.staff set active = false, updated_at = now() where name = btrim(p_name);
  if not found then
    raise exception 'Keine Person mit dem Namen %', p_name;
  end if;
  return btrim(p_name) || ' gesperrt';
end $$;

-- Für gekoppelte Tablets: aktive Personen mit PIN-Hashes (nie die PINs selbst)
create or replace function public.pinkus_staff(p_token text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d pinkus.devices;
begin
  d := pinkus.device_for(p_token);
  return jsonb_build_object(
    'staff', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'salt', encode(pin_salt, 'hex'),
                                                           'hash', encode(pin_hash, 'hex'), 'iter', iterations)
                                        order by name)
                         from pinkus.staff where active), '[]'::jsonb),
    'version', (select coalesce(extract(epoch from max(updated_at)), 0)::text || ':' || count(*) from pinkus.staff));
end $$;

-- ---------- Gerätestatus (Abschluss über alle Kassen, Support) ----------
-- Jedes Tablet meldet bei jedem Abgleich seine App-Version und wie viele Buchungen bei ihm noch warten.
-- Vor Kassen- und Tagesabschluss fragt das Tablet, ob eine andere Kasse noch Buchungen hat oder nicht erreichbar ist.
alter table pinkus.devices add column if not exists app_version text;
alter table pinkus.devices add column if not exists pending integer not null default 0;
alter table pinkus.devices add column if not exists status_at timestamptz;

create or replace function public.pinkus_hello(p_token text, p_version text, p_pending integer)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  d pinkus.devices;
begin
  d := pinkus.device_for(p_token);
  update pinkus.devices
     set app_version = left(coalesce(p_version, ''), 40), pending = greatest(coalesce(p_pending, 0), 0), status_at = now()
   where id = d.id;
end $$;

-- Alle Tablets, die seit Beginn des laufenden Abends (sonst: in den letzten 18 Stunden) Kontakt hatten
create or replace function public.pinkus_devices(p_token text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d      pinkus.devices;
  v_from timestamptz;
begin
  d := pinkus.device_for(p_token);
  select max(received_at) into v_from from pinkus.events where type = 'dayOpen';
  v_from := greatest(coalesce(v_from, now() - interval '18 hours'), now() - interval '18 hours');
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'kasse', x.kasse, 'name', x.name, 'me', x.id = d.id, 'pending', x.pending, 'version', x.app_version,
             'seen', (extract(epoch from x.last_seen) * 1000)::bigint, 'now', (extract(epoch from now()) * 1000)::bigint)
           order by x.kasse, x.name)
      from pinkus.devices x
     where x.active and x.last_seen >= v_from), '[]'::jsonb);
end $$;

-- ---------- Fehlerprotokoll der Tablets ----------
-- Abstürze und Speicherfehler landen hier, damit Fehler auch ohne Anruf aus dem Foyer auffallen.
-- Im SQL Editor: select * from pinkus.client_log order by id desc limit 50;
create table if not exists pinkus.client_log (
  id          bigint generated always as identity primary key,
  device_id   uuid not null references pinkus.devices (id),
  kasse       text not null,
  ts          bigint not null,                        -- Gerätezeit in ms
  kind        text not null,
  msg         text not null,
  stack       text,
  app_version text,
  count       integer not null default 1,
  received_at timestamptz not null default now()
);

create or replace function public.pinkus_log(p_token text, p_entries jsonb)
returns integer
language plpgsql security definer set search_path = '' as $$
declare
  d pinkus.devices;
  n integer;
begin
  d := pinkus.device_for(p_token);
  if jsonb_typeof(p_entries) is distinct from 'array' or jsonb_array_length(p_entries) > 50 then
    raise exception 'Ungültiges Protokoll' using errcode = '22023';
  end if;
  insert into pinkus.client_log (device_id, kasse, ts, kind, msg, stack, app_version, count)
  select d.id, d.kasse,
         case when coalesce(e ->> 'ts', '') ~ '^[0-9]{10,15}$' then (e ->> 'ts')::bigint else 0 end,
         left(coalesce(e ->> 'kind', '?'), 20), left(coalesce(e ->> 'msg', ''), 500), left(e ->> 'stack', 2000),
         left(e ->> 'v', 40),
         case when coalesce(e ->> 'count', '') ~ '^[0-9]{1,6}$' then (e ->> 'count')::int else 1 end
    from jsonb_array_elements(p_entries) e;
  get diagnostics n = row_count;
  -- Protokoll klein halten: nur die letzten 90 Tage
  delete from pinkus.client_log where received_at < now() - interval '90 days';
  return n;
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
revoke execute on function public.pinkus_staff(text) from public;
grant execute on function public.pinkus_pair(text, text, text) to anon, authenticated;
grant execute on function public.pinkus_push(text, jsonb) to anon, authenticated;
grant execute on function public.pinkus_pull(text, bigint, integer) to anon, authenticated;
grant execute on function public.pinkus_staff(text) to anon, authenticated;
revoke execute on function public.pinkus_hello(text, text, integer) from public;
revoke execute on function public.pinkus_devices(text) from public;
revoke execute on function public.pinkus_log(text, jsonb) from public;
grant execute on function public.pinkus_hello(text, text, integer) to anon, authenticated;
grant execute on function public.pinkus_devices(text) to anon, authenticated;
grant execute on function public.pinkus_log(text, jsonb) to anon, authenticated;

-- =====================================================================
-- Nach dem Ausführen einmalig den Kopplungscode setzen (mind. 8 Zeichen):
--   select pinkus.set_pairing_code('hier-einen-langen-code');
-- Personal anlegen bzw. PIN ändern (4–8 Ziffern), Person sperren:
--   select pinkus.staff_set('Alex', '482915');
--   select pinkus.staff_disable('Alex');
--   select name, active, updated_at from pinkus.staff order by name;
-- Ein Tablet sperren:
--   update pinkus.devices set active = false where name = 'Kerle-iPad';
-- =====================================================================
