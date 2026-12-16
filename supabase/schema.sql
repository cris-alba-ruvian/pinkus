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
-- Betriebsdaten für Belege und Export (Name, Anschrift, Steuernummer …), gepflegt von der Leitung
alter table pinkus.settings add column if not exists business jsonb;
-- Gäste-Bestellung: offen ja/nein, Schlüssel im QR-Code (neu erzeugen macht alte Codes ungültig), Karte als Rückfall
alter table pinkus.settings add column if not exists guest_open boolean not null default false;
alter table pinkus.settings add column if not exists guest_key text;
alter table pinkus.settings add column if not exists guest_menu jsonb;
alter table pinkus.settings add column if not exists guest_kaffee boolean not null default true; -- Kaffeebar besetzt?

create table if not exists pinkus.devices (
  id         uuid primary key default gen_random_uuid(),
  kasse      text not null check (kasse in ('wn1', 'wn2', 'kerle', 'kaffee', 'buero')),
  name       text not null default '',
  token_hash text not null unique,                    -- nur der SHA-256-Hash, nie das Token selbst
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  last_seen  timestamptz
);

-- „buero“: Laptop/Tablet nur für die Verwaltung (Getränkekarte), bucht nie selbst
alter table pinkus.devices drop constraint if exists devices_kasse_check;
alter table pinkus.devices add constraint devices_kasse_check check (kasse in ('wn1', 'wn2', 'kerle', 'kaffee', 'buero'));

create table if not exists pinkus.events (
  seq         bigint generated always as identity primary key,
  id          text not null unique check (length(id) between 8 and 64),
  type        text not null check (type in ('sale', 'storno', 'line', 'allDone', 'served', 'setting',
                                            'drawerMove', 'drawerCount', 'drawerClose', 'zClose', 'dayOpen', 'tse')),
  dev         text not null check (dev in ('wn1', 'wn2', 'kerle', 'kaffee')),
  usr         text,
  ts          bigint not null,                        -- Gerätezeit in ms
  src         text,
  data        jsonb not null default '{}'::jsonb,
  device_id   uuid not null references pinkus.devices (id),
  received_at timestamptz not null default now()
);
-- Ereignistypen (bei neuen Typen hier und in pinkus_push ergänzen). „tse“: Signatur der TSE zu einem Beleg.
alter table pinkus.events drop constraint if exists events_type_check;
alter table pinkus.events add constraint events_type_check check (type in ('sale', 'storno', 'line', 'allDone', 'served', 'setting',
  'drawerMove', 'drawerCount', 'drawerClose', 'zClose', 'dayOpen', 'tse'));
create index if not exists events_day_open on pinkus.events (seq) where type = 'dayOpen';
create index if not exists events_receipts on pinkus.events (dev) where type in ('sale', 'storno');
create index if not exists events_ts on pinkus.events (ts);   -- Auswertungen nach Zeitraum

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
  if p_kasse not in ('wn1', 'wn2', 'kerle', 'kaffee', 'buero') then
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
  if d.kasse = 'buero' and jsonb_array_length(p_events) > 0 then
    raise exception 'Ein Büro-Gerät bucht nicht' using errcode = '42501';
  end if;
  -- Ein Tablet bucht nur als seine eigene Kasse. So bleiben Belegnummern pro Kasse eindeutig.
  if exists (select 1 from jsonb_array_elements(p_events) e where e ->> 'dev' is distinct from d.kasse) then
    raise exception 'Ereignis gehört nicht zur Kasse dieses Geräts' using errcode = '42501';
  end if;
  if exists (select 1 from jsonb_array_elements(p_events) e
              where e ->> 'type' not in ('sale', 'storno', 'line', 'allDone', 'served', 'setting',
                                         'drawerMove', 'drawerCount', 'drawerClose', 'zClose', 'dayOpen', 'tse')
                 or coalesce(e ->> 'ts', '') !~ '^[0-9]{10,15}$') then
    raise exception 'Unbekannter Ereignistyp oder ungültige Zeit (App aktualisieren?)' using errcode = '22023';
  end if;

  -- Uploads nacheinander speichern. Sonst könnte eine Buchung mit kleinerer Nummer erst sichtbar werden, nachdem ein
  -- anderes Tablet schon eine größere abgeholt hat: sein Abruf beginnt dann dahinter und übersieht sie für immer.
  perform pg_advisory_xact_lock(7465871);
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
-- Rolle: „service“ verkauft, „leitung“ darf zusätzlich die Getränkekarte pflegen
alter table pinkus.staff add column if not exists role text not null default 'service';
alter table pinkus.staff drop constraint if exists staff_role_check;
alter table pinkus.staff add constraint staff_role_check check (role in ('service', 'leitung'));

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

-- Rolle setzen (im SQL Editor): select pinkus.staff_role('Alex', 'leitung');   zurück: 'service'
create or replace function pinkus.staff_role(p_name text, p_role text) returns text
language plpgsql set search_path = '' as $$
begin
  update pinkus.staff set role = p_role, updated_at = now() where name = btrim(p_name);
  if not found then
    raise exception 'Keine Person mit dem Namen %', p_name;
  end if;
  return btrim(p_name) || ' hat jetzt die Rolle ' || p_role;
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
                                                           'hash', encode(pin_hash, 'hex'), 'iter', iterations, 'role', role)
                                        order by name)
                         from pinkus.staff where active), '[]'::jsonb),
    'version', (select coalesce(extract(epoch from max(updated_at)), 0)::text || ':' || count(*) from pinkus.staff));
end $$;

-- ---------- Getränkekarte ----------
-- Die Leitung pflegt die Karte in der App (Bereich „Verwaltung“), jederzeit, auch tagsüber vom Büro-Laptop.
-- Alle Tablets holen sie beim Abgleich. Getränke werden nie gelöscht, nur deaktiviert.
-- Jede Änderung steht unveränderlich im Änderungsprotokoll (wer, wann, vorher, nachher).
create table if not exists pinkus.products (
  id         text primary key check (id ~ '^[a-z0-9_-]{2,24}$'),
  data       jsonb not null,                          -- Name, Preis (Cent), Steuersatz, Kategorie, Theken, Zubereitung …
  active     boolean not null default true,
  sort       integer not null default 0,
  updated_at timestamptz not null default now(),
  updated_by text
);

create table if not exists pinkus.product_log (
  id         bigint generated always as identity primary key,
  product_id text not null,
  by_name    text not null,
  device_id  uuid references pinkus.devices (id),
  old        jsonb,                                   -- null = neu angelegt
  new        jsonb not null,
  at         timestamptz not null default now()
);
drop trigger if exists product_log_immutable on pinkus.product_log;
create trigger product_log_immutable before update or delete on pinkus.product_log
  for each row execute function pinkus.forbid_change();

create or replace function public.pinkus_products(p_token text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d pinkus.devices;
begin
  d := pinkus.device_for(p_token);
  return jsonb_build_object(
    'business', (select business from pinkus.settings where id),
    'products', coalesce((select jsonb_agg(p.data || jsonb_build_object('id', p.id, 'active', p.active, 'sort', p.sort)
                                           order by p.sort, p.id) from pinkus.products p), '[]'::jsonb),
    'version', (select coalesce(extract(epoch from max(updated_at)), 0)::text || ':' || count(*) from pinkus.products));
end $$;

-- Letzte Änderungen an der Karte (für die Verwaltung)
create or replace function public.pinkus_product_log(p_token text, p_limit integer default 50)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d pinkus.devices;
begin
  d := pinkus.device_for(p_token);
  return coalesce((select jsonb_agg(jsonb_build_object('id', l.product_id, 'by', l.by_name, 'old', l.old, 'new', l.new,
                                                     'at', (extract(epoch from l.at) * 1000)::bigint) order by l.id desc)
                     from (select * from pinkus.product_log order by id desc
                            limit least(greatest(coalesce(p_limit, 50), 1), 200)) l), '[]'::jsonb);
end $$;

-- Speichern: nur aktive Personen mit Rolle „leitung“; die PIN wird hier auf dem Server geprüft.
-- p_products: Liste von Getränken (beim allerersten Speichern die ganze eingebaute Karte).
create or replace function public.pinkus_products_save(p_token text, p_user text, p_pin text, p_products jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d        pinkus.devices;
  st       pinkus.staff;
  e        jsonb;
  v_id     text;
  v_data   jsonb;
  v_active boolean;
  v_sort   integer;
  cur      pinkus.products;
begin
  d := pinkus.device_for(p_token);
  select * into st from pinkus.staff where name = btrim(coalesce(p_user, '')) and active;
  if not found or st.role <> 'leitung' then
    perform pg_sleep(0.4);
    raise exception 'Nur die Leitung darf die Getränkekarte ändern' using errcode = '42501';
  end if;
  if pinkus.pbkdf2_sha256(coalesce(p_pin, ''), st.pin_salt, st.iterations) <> st.pin_hash then
    perform pg_sleep(0.4);
    raise exception 'PIN falsch' using errcode = '28P01';
  end if;
  if jsonb_typeof(p_products) is distinct from 'array' or jsonb_array_length(p_products) not between 1 and 300 then
    raise exception 'Ungültige Getränkeliste' using errcode = '22023';
  end if;

  for e in select * from jsonb_array_elements(p_products) loop
    v_id := e ->> 'id';
    if coalesce(v_id, '') !~ '^[a-z0-9_-]{2,24}$'
       or length(btrim(coalesce(e ->> 'name', ''))) not between 1 and 40
       or coalesce(e ->> 'price', '') !~ '^[0-9]{1,6}$' or (e ->> 'price')::int > 100000
       or coalesce(e ->> 'vat', '') not in ('19', '7')
       or coalesce(e ->> 'cat', '') not in ('bier', 'wein', 'aperitif', 'soft', 'heiss', 'snack')
       or jsonb_typeof(e -> 'stations') is distinct from 'array' or jsonb_array_length(e -> 'stations') = 0
       or coalesce(e ->> 'active', 'true') not in ('true', 'false')
       or coalesce(e ->> 'sort', '0') !~ '^-?[0-9]{1,6}$'
       or length(e::text) > 4000 then
      raise exception 'Getränk „%“ ist unvollständig oder ungültig', coalesce(e ->> 'name', v_id) using errcode = '22023';
    end if;
    v_active := coalesce((e ->> 'active')::boolean, true);
    v_sort := coalesce((e ->> 'sort')::int, 0);
    v_data := e - 'id' - 'active' - 'sort';
    select * into cur from pinkus.products where id = v_id;
    if not found then
      insert into pinkus.products (id, data, active, sort, updated_by) values (v_id, v_data, v_active, v_sort, st.name);
      insert into pinkus.product_log (product_id, by_name, device_id, old, new) values (v_id, st.name, d.id, null, e);
    elsif cur.data is distinct from v_data or cur.active is distinct from v_active or cur.sort is distinct from v_sort then
      update pinkus.products set data = v_data, active = v_active, sort = v_sort, updated_at = now(), updated_by = st.name
       where id = v_id;
      insert into pinkus.product_log (product_id, by_name, device_id, old, new)
      values (v_id, st.name, d.id, cur.data || jsonb_build_object('id', cur.id, 'active', cur.active, 'sort', cur.sort), e);
    end if;
  end loop;
  return public.pinkus_products(p_token);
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

-- ---------- Gäste-Bestellung ----------
-- Gäste bestellen ohne Anmeldung (Rolle anon) mit dem Schlüssel aus dem QR-Code. Eine Gastbestellung ist kein Umsatz:
-- die Kasse übernimmt sie als normalen Pausen-Bon und kassiert dort. Preise rechnet immer der Server.
create table if not exists pinkus.guest_orders (
  id         uuid primary key default gen_random_uuid(),
  secret     text not null default encode(extensions.gen_random_bytes(16), 'hex'),
  code       text not null,
  name       text not null,
  area       text not null check (area in ('whynot', 'kerle', 'kaffee')),
  lines      jsonb not null,
  total      integer not null,
  status     text not null default 'neu' check (status in ('neu', 'angenommen', 'bezahlt', 'abgelehnt')),
  kasse      text,                                     -- welche Kasse sie angenommen hat
  info       jsonb,                                    -- Beleg, Platz oder Grund der Ablehnung
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists guest_orders_open on pinkus.guest_orders (created_at) where status in ('neu', 'angenommen');

-- Karte für Gäste: die gepflegte Karte, sonst die zuletzt von einer Kasse mitgeschickte (eingebaute) Karte
create or replace function pinkus.guest_menu()
returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when exists (select 1 from pinkus.products)
    then coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.data ->> 'name', 'sub', coalesce(p.data ->> 'sub', ''),
                    'price', (p.data ->> 'price')::int, 'cat', p.data ->> 'cat', 'stations', p.data -> 'stations',
                    'variants', case when jsonb_typeof(p.data -> 'variants') = 'array' then p.data -> 'variants' else '[]'::jsonb end)
                    order by p.sort, p.id) from pinkus.products p where p.active), '[]'::jsonb)
    else coalesce((select guest_menu from pinkus.settings where id), '[]'::jsonb) end
$$;

create or replace function public.pinkus_guest_menu(p_key text)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  s pinkus.settings;
begin
  select * into s from pinkus.settings where id;
  if s.guest_key is null or coalesce(p_key, '') <> s.guest_key then
    raise exception 'Dieser QR-Code ist nicht mehr gültig' using errcode = '28000';
  end if;
  return jsonb_build_object('open', s.guest_open, 'kaffee', s.guest_kaffee, 'business', s.business ->> 'name', 'menu', pinkus.guest_menu());
end $$;

create or replace function public.pinkus_guest_order(p_key text, p_name text, p_area text, p_lines jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s      pinkus.settings;
  m      jsonb := pinkus.guest_menu();
  l      jsonb;
  p      jsonb;
  v_qty  integer;
  v_var  text;
  v_out  jsonb := '[]'::jsonb;
  v_sum  integer := 0;
  v_name text := left(btrim(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]<>]', '', 'g')), 30);
  v_code text;
  r      pinkus.guest_orders;
begin
  select * into s from pinkus.settings where id;
  if s.guest_key is null or coalesce(p_key, '') <> s.guest_key then
    raise exception 'Dieser QR-Code ist nicht mehr gültig' using errcode = '28000';
  end if;
  if not s.guest_open then
    raise exception 'Bestellen ist gerade nicht möglich. Bitte direkt an der Theke bestellen.' using errcode = '55000';
  end if;
  -- Schutz vor Überlastung und Spielerei
  if (select count(*) from pinkus.guest_orders where created_at > now() - interval '1 minute') >= 40
     or (select count(*) from pinkus.guest_orders where status in ('neu', 'angenommen') and created_at > now() - interval '12 hours') >= 200 then
    raise exception 'Gerade sehr viele Bestellungen. Bitte gleich noch einmal versuchen oder an der Theke bestellen.' using errcode = '53400';
  end if;
  if v_name = '' then raise exception 'Bitte einen Namen angeben' using errcode = '22023'; end if;
  if coalesce(p_area, '') not in ('whynot', 'kerle', 'kaffee') then raise exception 'Bitte eine Theke wählen' using errcode = '22023'; end if;
  if p_area = 'kaffee' and not s.guest_kaffee then raise exception 'Die Kaffeebar ist heute nicht besetzt' using errcode = '22023'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 15 then
    raise exception 'Bestellung leer oder zu groß' using errcode = '22023';
  end if;
  for l in select * from jsonb_array_elements(p_lines) loop
    select x into p from jsonb_array_elements(m) x where x ->> 'id' = l ->> 'pid';
    if p is null then raise exception 'Ein Getränk gibt es nicht mehr auf der Karte' using errcode = '22023'; end if;
    if jsonb_typeof(p -> 'stations') = 'array' and not (p -> 'stations') ? (case when p_area = 'kaffee' then 'kaffee' else 'bar' end) then
      raise exception '% gibt es an dieser Theke nicht', p ->> 'name' using errcode = '22023';
    end if;
    if coalesce(l ->> 'qty', '') !~ '^[0-9]{1,2}$' or (l ->> 'qty')::int not between 1 and 10 then
      raise exception 'Menge 1 bis 10' using errcode = '22023';
    end if;
    v_qty := (l ->> 'qty')::int;
    v_var := nullif(l ->> 'variant', '');
    if jsonb_array_length(coalesce(p -> 'variants', '[]'::jsonb)) > 0 then
      if v_var is null or not (p -> 'variants') ? v_var then raise exception 'Bitte eine Sorte wählen' using errcode = '22023'; end if;
    else
      v_var := null;
    end if;
    v_out := v_out || jsonb_build_array(jsonb_build_object('pid', p ->> 'id',
      'name', (p ->> 'name') || coalesce(' · ' || v_var, ''), 'variant', v_var, 'qty', v_qty, 'price', (p ->> 'price')::int));
    v_sum := v_sum + v_qty * (p ->> 'price')::int;
    p := null;
  end loop;
  -- vierstelliger Code, eindeutig unter den offenen Bestellungen
  loop
    v_code := (1000 + floor(random() * 9000))::int::text;
    exit when not exists (select 1 from pinkus.guest_orders where code = v_code and status in ('neu', 'angenommen'));
  end loop;
  insert into pinkus.guest_orders (code, name, area, lines, total) values (v_code, v_name, p_area, v_out, v_sum) returning * into r;
  perform realtime.send(jsonb_build_object('t', 'gast'), 'gast', 'pinkus', false);
  return jsonb_build_object('id', r.id, 'secret', r.secret, 'code', r.code, 'name', r.name, 'area', r.area,
                            'lines', r.lines, 'total', r.total, 'status', r.status);
end $$;

-- Stand für den Gast: nur mit dem Geheimnis seiner Bestellung
create or replace function public.pinkus_guest_status(p_id uuid, p_secret text)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  r pinkus.guest_orders;
begin
  select * into r from pinkus.guest_orders where id = p_id and secret = coalesce(p_secret, '');
  if not found then raise exception 'Bestellung nicht gefunden' using errcode = 'P0002'; end if;
  return jsonb_build_object('id', r.id, 'code', r.code, 'name', r.name, 'area', r.area, 'lines', r.lines, 'total', r.total,
                            'status', r.status, 'place', r.info ->> 'place', 'reason', r.info ->> 'reason');
end $$;

-- Kasse: Gäste-Bestellung öffnen/schließen. Beim Öffnen schickt die Kasse ihre Karte mit (Rückfall, solange die
-- Karte nie auf dem Server gepflegt wurde). p_rotate = neuer Schlüssel, alte QR-Codes werden ungültig.
create or replace function public.pinkus_guest_setup(p_token text, p_open boolean, p_menu jsonb default null, p_rotate boolean default false, p_kaffee boolean default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d pinkus.devices;
  s pinkus.settings;
begin
  d := pinkus.device_for(p_token);
  if d.kasse = 'buero' then raise exception 'Das Büro-Gerät nimmt keine Bestellungen an' using errcode = '42501'; end if;
  if p_menu is not null and (jsonb_typeof(p_menu) <> 'array' or jsonb_array_length(p_menu) > 300 or length(p_menu::text) > 200000) then
    raise exception 'Ungültige Karte' using errcode = '22023';
  end if;
  update pinkus.settings set
    guest_open = coalesce(p_open, guest_open),
    guest_key  = case when guest_key is null or p_rotate then encode(extensions.gen_random_bytes(12), 'hex') else guest_key end,
    guest_menu = coalesce(p_menu, guest_menu),
    guest_kaffee = coalesce(p_kaffee, guest_kaffee)
  where id returning * into s;
  delete from pinkus.guest_orders where created_at < now() - interval '2 days';
  return jsonb_build_object('open', s.guest_open, 'key', s.guest_key);
end $$;

-- Kasse: offene Bestellungen (neu, oder von dieser Kasse angenommen) der letzten 12 Stunden, dazu der Stand
create or replace function public.pinkus_guest_list(p_token text)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  d pinkus.devices;
  s pinkus.settings;
begin
  d := pinkus.device_for(p_token);
  select * into s from pinkus.settings where id;
  return jsonb_build_object('open', s.guest_open, 'key', s.guest_key, 'orders',
    coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'code', g.code, 'name', g.name, 'area', g.area, 'lines', g.lines,
                     'total', g.total, 'status', g.status, 'kasse', g.kasse, 'created', (extract(epoch from g.created_at) * 1000)::bigint)
                     order by g.created_at)
                from pinkus.guest_orders g
               where g.created_at > now() - interval '12 hours'
                 and (g.status = 'neu' or (g.status = 'angenommen' and g.kasse = d.kasse))), '[]'::jsonb));
end $$;

-- Kasse: Stand ändern. neu → angenommen (nur eine Kasse), angenommen → neu (zurückgeben), → bezahlt, → abgelehnt
create or replace function public.pinkus_guest_update(p_token text, p_id uuid, p_status text, p_info jsonb default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d pinkus.devices;
  r pinkus.guest_orders;
begin
  d := pinkus.device_for(p_token);
  select * into r from pinkus.guest_orders where id = p_id for update;
  if not found then raise exception 'Bestellung nicht gefunden' using errcode = 'P0002'; end if;
  if not (
       (p_status = 'angenommen' and r.status = 'neu')
    or (p_status = 'neu' and r.status = 'angenommen' and r.kasse = d.kasse)
    or (p_status = 'bezahlt' and r.status in ('neu', 'angenommen') and coalesce(r.kasse, d.kasse) = d.kasse)
    or (p_status = 'abgelehnt' and (r.status = 'neu' or (r.status = 'angenommen' and r.kasse = d.kasse)))) then
    raise exception 'Diese Bestellung wurde schon an einer anderen Kasse bearbeitet' using errcode = '40001';
  end if;
  update pinkus.guest_orders set status = p_status, kasse = case when p_status = 'neu' then null else d.kasse end,
         info = case when p_info is null then info else left(p_info::text, 500)::jsonb end, updated_at = now()
   where id = p_id returning * into r;
  return jsonb_build_object('id', r.id, 'status', r.status, 'kasse', r.kasse);
end $$;

-- ---------- Betriebsdaten speichern (nur Leitung, mit PIN) ----------
-- Änderungen landen im selben unveränderlichen Protokoll wie die Getränkekarte (product_id = '_betrieb').
create or replace function public.pinkus_business_save(p_token text, p_user text, p_pin text, p_data jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d   pinkus.devices;
  st  pinkus.staff;
  v   jsonb := '{}'::jsonb;
  k   text;
  old jsonb;
begin
  d := pinkus.device_for(p_token);
  select * into st from pinkus.staff where name = btrim(coalesce(p_user, '')) and active;
  if not found or st.role <> 'leitung' then
    perform pg_sleep(0.4);
    raise exception 'Nur die Leitung darf die Betriebsdaten ändern' using errcode = '42501';
  end if;
  if pinkus.pbkdf2_sha256(coalesce(p_pin, ''), st.pin_salt, st.iterations) <> st.pin_hash then
    perform pg_sleep(0.4);
    raise exception 'PIN falsch' using errcode = '28P01';
  end if;
  if jsonb_typeof(p_data) is distinct from 'object' then
    raise exception 'Ungültige Betriebsdaten' using errcode = '22023';
  end if;
  foreach k in array array['name', 'strasse', 'plz', 'ort', 'telefon', 'stnr', 'ustid', 'fuss'] loop
    v := v || jsonb_build_object(k, btrim(coalesce(p_data ->> k, '')));
  end loop;
  if length(v ->> 'name') not between 1 and 60 or length(v ->> 'strasse') > 60 or length(v ->> 'ort') > 40
     or length(v ->> 'telefon') > 30 or length(v ->> 'fuss') > 120
     or (v ->> 'plz') !~ '^([0-9]{5})?$'
     or (v ->> 'stnr') !~ '^([0-9][0-9 /]{8,18}[0-9])?$'
     or (v ->> 'ustid') !~ '^(DE[0-9]{9})?$' then
    raise exception 'Betriebsdaten unvollständig oder ungültig' using errcode = '22023';
  end if;
  select business into old from pinkus.settings where id;
  if old is distinct from v then
    update pinkus.settings set business = v, updated_at = now() where id;
    insert into pinkus.product_log (product_id, by_name, device_id, old, new) values ('_betrieb', st.name, d.id, old, v);
  end if;
  return v;
end $$;

-- ---------- Auswertungen (nur Leitung, mit PIN) ----------
-- Die Tablets kennen nur den laufenden Abend. Für Auswertungen über Wochen und Monate holt die Leitung die
-- Buchungen eines Zeitraums seitenweise (p_after = letzte seq der vorigen Seite). Gerechnet wird in der App.
create or replace function public.pinkus_report_events(p_token text, p_user text, p_pin text, p_from bigint, p_to bigint,
                                                       p_after bigint default 0, p_limit integer default 5000)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d       pinkus.devices;
  st      pinkus.staff;
  v_limit integer := least(greatest(coalesce(p_limit, 5000), 1), 5000);
  v_rows  jsonb;
  v_last  bigint;
  v_n     integer;
begin
  d := pinkus.device_for(p_token);
  select * into st from pinkus.staff where name = btrim(coalesce(p_user, '')) and active;
  if not found or st.role <> 'leitung' then
    perform pg_sleep(0.4);
    raise exception 'Nur die Leitung darf Auswertungen abrufen' using errcode = '42501';
  end if;
  if pinkus.pbkdf2_sha256(coalesce(p_pin, ''), st.pin_salt, st.iterations) <> st.pin_hash then
    perform pg_sleep(0.4);
    raise exception 'PIN falsch' using errcode = '28P01';
  end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > 400::bigint * 86400000 then
    raise exception 'Zeitraum ungültig (höchstens 400 Tage)' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'type', type, 'dev', dev, 'user', usr, 'ts', ts,
                                               'src', src, 'data', data, 'seq', seq) order by seq), '[]'::jsonb),
         max(seq), count(*)
    into v_rows, v_last, v_n
    from (select * from pinkus.events
           where ts >= p_from and ts < p_to and seq > coalesce(p_after, 0)
             and type in ('sale', 'storno', 'tse', 'dayOpen', 'zClose', 'drawerClose')
           order by seq limit v_limit) e;
  return jsonb_build_object('events', v_rows, 'last', coalesce(v_last, p_after), 'more', v_n = v_limit);
end $$;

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
revoke execute on function public.pinkus_products(text) from public;
revoke execute on function public.pinkus_product_log(text, integer) from public;
revoke execute on function public.pinkus_products_save(text, text, text, jsonb) from public;
grant execute on function public.pinkus_products(text) to anon, authenticated;
grant execute on function public.pinkus_product_log(text, integer) to anon, authenticated;
grant execute on function public.pinkus_products_save(text, text, text, jsonb) to anon, authenticated;
revoke execute on function public.pinkus_guest_menu(text) from public;
revoke execute on function public.pinkus_guest_order(text, text, text, jsonb) from public;
revoke execute on function public.pinkus_guest_status(uuid, text) from public;
revoke execute on function public.pinkus_guest_setup(text, boolean, jsonb, boolean, boolean) from public;
revoke execute on function public.pinkus_guest_list(text) from public;
revoke execute on function public.pinkus_guest_update(text, uuid, text, jsonb) from public;
grant execute on function public.pinkus_guest_menu(text) to anon, authenticated;
grant execute on function public.pinkus_guest_order(text, text, text, jsonb) to anon, authenticated;
grant execute on function public.pinkus_guest_status(uuid, text) to anon, authenticated;
grant execute on function public.pinkus_guest_setup(text, boolean, jsonb, boolean, boolean) to anon, authenticated;
grant execute on function public.pinkus_guest_list(text) to anon, authenticated;
grant execute on function public.pinkus_guest_update(text, uuid, text, jsonb) to anon, authenticated;
revoke execute on function public.pinkus_business_save(text, text, text, jsonb) from public;
grant execute on function public.pinkus_business_save(text, text, text, jsonb) to anon, authenticated;
revoke execute on function public.pinkus_report_events(text, text, text, bigint, bigint, bigint, integer) from public;
grant execute on function public.pinkus_report_events(text, text, text, bigint, bigint, bigint, integer) to anon, authenticated;

-- =====================================================================
-- Nach dem Ausführen einmalig den Kopplungscode setzen (mind. 8 Zeichen):
--   select pinkus.set_pairing_code('hier-einen-langen-code');
-- Personal anlegen bzw. PIN ändern (4–8 Ziffern), Person sperren:
--   select pinkus.staff_set('Alex', '482915');
--   select pinkus.staff_disable('Alex');
-- Rolle „Leitung“ (darf die Getränkekarte pflegen) bzw. zurück zu „service“:
--   select pinkus.staff_role('Alex', 'leitung');
--   select name, active, updated_at from pinkus.staff order by name;
-- Ein Tablet sperren:
--   update pinkus.devices set active = false where name = 'Kerle-iPad';
-- =====================================================================
