-- ============================================================================
-- FlyBye — UNIFIED canonical schema (business networking)
-- Shared by the web (flybye-webapp) and mobile (flybye) apps.
-- Target project: pngjuliouszzhylkimsd
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste ALL ->
-- Run. Safe to run on an EMPTY project. Mostly idempotent.
-- After running: seed airports (section 12), and add the auth redirect URL
-- flybye://reset-password (mobile) + your web origin under Auth -> URL Config.
-- ============================================================================

-- 0. RESET  ⚠️ DESTRUCTIVE ----------------------------------------------------
-- Drops the pre-existing (Lovable/pre-pivot) tables so the unified schema can be
-- created clean. SAFE on this fresh project (no real users/data). If you ever run
-- this against a project WITH data you care about, remove this section first.
drop table if exists
  public.messages, public.conversations, public.matches, public.swipes,
  public.location_shares, public.reports, public.blocks,
  public.verification_requests, public.attestations, public.subscriptions,
  public.flights, public.airport_pois_cache, public.airports,
  public.email_send_log, public.email_send_state, public.email_unsubscribe_tokens,
  public.suppressed_emails, public.admins, public.profiles
  cascade;

drop type if exists
  public.networking_intent, public.verification_status, public.report_status,
  public.match_status, public.swipe_direction, public.subscription_tier
  cascade;

-- 1. Extensions --------------------------------------------------------------
create extension if not exists "uuid-ossp";
create extension if not exists "pg_trgm";

-- 2. Enums -------------------------------------------------------------------
do $$ begin
  create type networking_intent as enum ('hiring','partnerships','mentorship','networking');
exception when duplicate_object then null; end $$;

do $$ begin
  create type verification_status as enum ('none','pending','approved','rejected');
exception when duplicate_object then null; end $$;

do $$ begin
  create type report_status as enum ('open','reviewing','resolved','dismissed');
exception when duplicate_object then null; end $$;

-- 3. updated_at helper -------------------------------------------------------
create or replace function public.tg_set_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

-- ============================================================================
-- 4. profiles  (1-to-1 with auth.users: profiles.id = auth.users.id)
-- ============================================================================
create table if not exists public.profiles (
  id               uuid primary key references auth.users(id) on delete cascade,
  display_name     text not null default '' check (char_length(display_name) <= 60),
  avatar_url       text,                                   -- storage path in `avatars`
  bio              text check (char_length(bio) <= 400),
  -- business identity
  role             text,                                   -- e.g. "Product Lead"
  company          text,
  industry         text,
  intent           networking_intent,
  linkedin_url     text,
  -- travel / presence
  home_airport     text,
  current_airport  text,                                   -- IATA the user is at NOW
  present_until    timestamptz,                            -- discovery window end
  -- trust
  verified         boolean not null default false,
  verification_status verification_status not null default 'none',
  is_banned        boolean not null default false,
  -- meta
  last_seen_at     timestamptz not null default now(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index if not exists profiles_presence_idx
  on public.profiles (current_airport, present_until)
  where current_airport is not null;
create index if not exists profiles_last_seen_idx on public.profiles (last_seen_at desc);

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at before update on public.profiles
  for each row execute function public.tg_set_updated_at();

-- Auto-create a profile shell on signup; app onboarding fills the rest.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email,'@',1)))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============================================================================
-- 5. airports  (reference data — seed separately, section 12)
-- ============================================================================
create table if not exists public.airports (
  iata_code text primary key check (char_length(iata_code) = 3),
  icao_code text,
  name      text not null,
  city      text not null,
  country   text not null,
  timezone  text,
  latitude  double precision,
  longitude double precision
);
create index if not exists airports_city_trgm_idx on public.airports using gin (lower(city) gin_trgm_ops);
create index if not exists airports_name_trgm_idx on public.airports using gin (lower(name) gin_trgm_ops);

-- ============================================================================
-- 6. flights  (itinerary; the app also mirrors the active leg into
--    profiles.current_airport / present_until for fast discovery)
-- ============================================================================
create table if not exists public.flights (
  id                       uuid primary key default uuid_generate_v4(),
  user_id                  uuid not null references public.profiles(id) on delete cascade,
  flight_number            text,
  departure_airport        text not null,
  arrival_airport          text not null,
  departure_time           timestamptz not null,
  arrival_time             timestamptz not null,
  layover_airport          text,
  layover_duration_minutes integer,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);
create index if not exists flights_user_idx on public.flights (user_id);
create index if not exists flights_layover_idx on public.flights (layover_airport);

drop trigger if exists flights_set_updated_at on public.flights;
create trigger flights_set_updated_at before update on public.flights
  for each row execute function public.tg_set_updated_at();

-- ============================================================================
-- 7. conversations  (OPEN DM — canonical pair user_a_id < user_b_id,
--    created on first message; NO request/accept, NO mutual-like)
-- ============================================================================
create table if not exists public.conversations (
  id              uuid primary key default uuid_generate_v4(),
  user_a_id       uuid not null references public.profiles(id) on delete cascade,
  user_b_id       uuid not null references public.profiles(id) on delete cascade,
  created_at      timestamptz not null default now(),
  last_message_at timestamptz,
  unique (user_a_id, user_b_id),
  check (user_a_id < user_b_id)
);
create index if not exists conversations_a_idx on public.conversations (user_a_id, last_message_at desc);
create index if not exists conversations_b_idx on public.conversations (user_b_id, last_message_at desc);

-- ============================================================================
-- 8. messages  (realtime)
-- ============================================================================
create table if not exists public.messages (
  id              uuid primary key default uuid_generate_v4(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id       uuid not null references public.profiles(id) on delete cascade,
  body            text not null check (char_length(body) between 1 and 4000),
  created_at      timestamptz not null default now(),
  read_at         timestamptz
);
create index if not exists messages_conversation_idx on public.messages (conversation_id, created_at);

create or replace function public.tg_bump_conversation()
returns trigger language plpgsql as $$
begin
  update public.conversations set last_message_at = new.created_at where id = new.conversation_id;
  return new;
end $$;

drop trigger if exists messages_bump_conversation on public.messages;
create trigger messages_bump_conversation after insert on public.messages
  for each row execute function public.tg_bump_conversation();

-- ============================================================================
-- 9. blocks + reports  (safety / app-store compliance)
-- ============================================================================
create table if not exists public.blocks (
  blocker_id uuid not null references public.profiles(id) on delete cascade,
  blocked_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

create table if not exists public.reports (
  id          uuid primary key default uuid_generate_v4(),
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  reported_id uuid not null references public.profiles(id) on delete cascade,
  reason      text not null,
  details     text,
  status      report_status not null default 'open',
  created_at  timestamptz not null default now()
);
create index if not exists reports_status_idx on public.reports (status, created_at);

-- ============================================================================
-- 10. verification_requests  (government-ID upload -> review -> verified)
-- ============================================================================
create table if not exists public.verification_requests (
  id               uuid primary key default uuid_generate_v4(),
  user_id          uuid not null unique references public.profiles(id) on delete cascade,
  document_url     text not null,                          -- path in `id-documents` bucket
  status           verification_status not null default 'pending',
  reviewed_by      uuid references auth.users(id),
  reviewed_at      timestamptz,
  rejection_reason text,
  created_at       timestamptz not null default now()
);
create index if not exists verification_status_idx on public.verification_requests (status, created_at);

create or replace function public.tg_apply_verification()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' and (old.status is distinct from 'approved') then
    update public.profiles set verified = true, verification_status = 'approved' where id = new.user_id;
  elsif new.status = 'rejected' and (old.status is distinct from 'rejected') then
    update public.profiles set verified = false, verification_status = 'rejected' where id = new.user_id;
  end if;
  return new;
end $$;

drop trigger if exists verification_apply on public.verification_requests;
create trigger verification_apply after update on public.verification_requests
  for each row execute function public.tg_apply_verification();

-- ============================================================================
-- 11. location_shares (live lounge/terminal presence) + airport_pois_cache
-- ============================================================================
create table if not exists public.location_shares (
  id           uuid primary key default uuid_generate_v4(),
  user_id      uuid not null unique references public.profiles(id) on delete cascade,
  airport      text not null,
  terminal     text,
  zone         text,
  note         text,
  is_active    boolean not null default true,
  last_seen_at timestamptz not null default now(),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists location_shares_airport_active_idx on public.location_shares (airport, is_active);

drop trigger if exists location_shares_set_updated_at on public.location_shares;
create trigger location_shares_set_updated_at before update on public.location_shares
  for each row execute function public.tg_set_updated_at();

create table if not exists public.airport_pois_cache (
  iata       text not null,
  category   text not null,
  data       jsonb not null,
  fetched_at timestamptz not null default now(),
  unique (iata, category)
);
create index if not exists airport_pois_cache_lookup on public.airport_pois_cache (iata, category);

-- ============================================================================
-- 12. RLS
-- ============================================================================
alter table public.profiles              enable row level security;
alter table public.airports              enable row level security;
alter table public.flights               enable row level security;
alter table public.conversations         enable row level security;
alter table public.messages              enable row level security;
alter table public.blocks                enable row level security;
alter table public.reports               enable row level security;
alter table public.verification_requests enable row level security;
alter table public.location_shares       enable row level security;
alter table public.airport_pois_cache    enable row level security;

-- profiles: any authenticated user can browse (browse-before-verify); manage own row.
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated using (true);
drop policy if exists profiles_insert_own on public.profiles;
create policy profiles_insert_own on public.profiles for insert to authenticated with check (auth.uid() = id);
drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles for update to authenticated using (auth.uid() = id);

-- airports / poi cache: public read.
drop policy if exists airports_read on public.airports;
create policy airports_read on public.airports for select using (true);
drop policy if exists pois_read on public.airport_pois_cache;
create policy pois_read on public.airport_pois_cache for select using (true);

-- flights: everyone authenticated can read (needed for discovery/context); manage own.
drop policy if exists flights_read on public.flights;
create policy flights_read on public.flights for select to authenticated using (true);
drop policy if exists flights_write_own on public.flights;
create policy flights_write_own on public.flights for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- conversations: only participants can see; inserts go through the RPC (verified gate there).
drop policy if exists conversations_select on public.conversations;
create policy conversations_select on public.conversations for select to authenticated
  using (auth.uid() = user_a_id or auth.uid() = user_b_id);

-- messages: participants can read; sender must be a VERIFIED participant (browse-first, verify-to-message).
drop policy if exists messages_select on public.messages;
create policy messages_select on public.messages for select to authenticated using (
  exists (select 1 from public.conversations c
          where c.id = conversation_id and (auth.uid() = c.user_a_id or auth.uid() = c.user_b_id))
);
drop policy if exists messages_insert on public.messages;
create policy messages_insert on public.messages for insert to authenticated with check (
  auth.uid() = sender_id
  and exists (select 1 from public.profiles p where p.id = auth.uid() and p.verified = true)
  and exists (select 1 from public.conversations c
              where c.id = conversation_id and (auth.uid() = c.user_a_id or auth.uid() = c.user_b_id))
  and not exists (
    select 1 from public.blocks b
    join public.conversations c on c.id = conversation_id
    where (b.blocker_id = c.user_a_id and b.blocked_id = c.user_b_id)
       or (b.blocker_id = c.user_b_id and b.blocked_id = c.user_a_id)
  )
);

-- blocks / reports: user manages own.
drop policy if exists blocks_manage_own on public.blocks;
create policy blocks_manage_own on public.blocks for all to authenticated
  using (auth.uid() = blocker_id) with check (auth.uid() = blocker_id);
drop policy if exists reports_insert_own on public.reports;
create policy reports_insert_own on public.reports for insert to authenticated with check (auth.uid() = reporter_id);
drop policy if exists reports_select_own on public.reports;
create policy reports_select_own on public.reports for select to authenticated using (auth.uid() = reporter_id);

-- verification_requests: user manages own (review done via service role).
drop policy if exists vr_manage_own on public.verification_requests;
create policy vr_manage_own on public.verification_requests for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- location_shares: owner manages own; others read active shares.
drop policy if exists ls_manage_own on public.location_shares;
create policy ls_manage_own on public.location_shares for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists ls_read_active on public.location_shares;
create policy ls_read_active on public.location_shares for select to authenticated using (is_active = true);

-- ============================================================================
-- 13. RPCs
-- ============================================================================
-- Discover verified people at MY current airport, right now (excludes me, blocked, banned).
create or replace function public.discover_at_airport()
returns setof public.profiles language sql stable security definer set search_path = public as $$
  select p.*
  from public.profiles p
  join public.profiles me on me.id = auth.uid()
  where p.id <> auth.uid()
    and p.is_banned = false
    and me.current_airport is not null
    and p.current_airport = me.current_airport
    and (p.present_until is null or p.present_until > now())
    and not exists (select 1 from public.blocks b
                    where (b.blocker_id = auth.uid() and b.blocked_id = p.id)
                       or (b.blocker_id = p.id and b.blocked_id = auth.uid()))
  order by p.verified desc, p.last_seen_at desc;
$$;

-- Open a DM (create the canonical conversation if needed). Caller must be verified.
create or replace function public.get_or_create_conversation(other uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare a uuid; b uuid; cid uuid;
begin
  if other = auth.uid() then raise exception 'cannot message yourself'; end if;
  if not exists (select 1 from public.profiles where id = auth.uid() and verified = true) then
    raise exception 'verify your identity to start a conversation';
  end if;
  if exists (select 1 from public.blocks
             where (blocker_id = auth.uid() and blocked_id = other)
                or (blocker_id = other and blocked_id = auth.uid())) then
    raise exception 'conversation not allowed';
  end if;
  if auth.uid() < other then a := auth.uid(); b := other; else a := other; b := auth.uid(); end if;
  insert into public.conversations (user_a_id, user_b_id) values (a, b)
    on conflict (user_a_id, user_b_id) do nothing;
  select id into cid from public.conversations where user_a_id = a and user_b_id = b;
  return cid;
end $$;

-- Mark all messages in a conversation as read (for the current user's counterpart's messages).
create or replace function public.mark_conversation_read(conv uuid)
returns void language sql security definer set search_path = public as $$
  update public.messages set read_at = now()
  where conversation_id = conv and sender_id <> auth.uid() and read_at is null
    and exists (select 1 from public.conversations c
                where c.id = conv and (auth.uid() = c.user_a_id or auth.uid() = c.user_b_id));
$$;

-- Touch presence heartbeat.
create or replace function public.touch_last_seen()
returns void language sql security definer set search_path = public as $$
  update public.profiles set last_seen_at = now() where id = auth.uid();
$$;

grant execute on function public.discover_at_airport() to authenticated;
grant execute on function public.get_or_create_conversation(uuid) to authenticated;
grant execute on function public.mark_conversation_read(uuid) to authenticated;
grant execute on function public.touch_last_seen() to authenticated;

-- ============================================================================
-- 14. Storage buckets + policies
-- ============================================================================
insert into storage.buckets (id, name, public) values ('avatars','avatars', true)
  on conflict (id) do nothing;
insert into storage.buckets (id, name, public) values ('id-documents','id-documents', false)
  on conflict (id) do nothing;

drop policy if exists avatars_read on storage.objects;
create policy avatars_read on storage.objects for select using (bucket_id = 'avatars');
drop policy if exists avatars_write_own on storage.objects;
create policy avatars_write_own on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists avatars_update_own on storage.objects;
create policy avatars_update_own on storage.objects for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists avatars_delete_own on storage.objects;
create policy avatars_delete_own on storage.objects for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists iddocs_write_own on storage.objects;
create policy iddocs_write_own on storage.objects for insert to authenticated
  with check (bucket_id = 'id-documents' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists iddocs_read_own on storage.objects;
create policy iddocs_read_own on storage.objects for select to authenticated
  using (bucket_id = 'id-documents' and (storage.foldername(name))[1] = auth.uid()::text);

-- ============================================================================
-- 15. Realtime
-- ============================================================================
do $$ begin
  alter publication supabase_realtime add table public.messages;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.conversations;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.location_shares;
exception when duplicate_object then null; end $$;

-- ============================================================================
-- DONE (schema). The airports seed is appended below in the combined file
-- `supabase_apply.sql`. After applying, set Auth -> URL Configuration redirect
-- URLs: flybye://reset-password  and your web origin.
-- ============================================================================

-- ============================================================================
-- 16. AIRPORTS SEED (50 major airports) — columns match section 5
-- ============================================================================
-- ============================================================================
-- Top hub airports — enough to test the discover flow.
-- Expand later with the full OurAirports CSV.
-- ============================================================================

insert into public.airports (iata_code, icao_code, name, city, country, timezone, latitude, longitude) values
  ('ATL','KATL','Hartsfield-Jackson Atlanta International','Atlanta','US','America/New_York',33.6407,-84.4277),
  ('JFK','KJFK','John F. Kennedy International','New York','US','America/New_York',40.6413,-73.7781),
  ('LGA','KLGA','LaGuardia','New York','US','America/New_York',40.7769,-73.8740),
  ('EWR','KEWR','Newark Liberty International','Newark','US','America/New_York',40.6895,-74.1745),
  ('LAX','KLAX','Los Angeles International','Los Angeles','US','America/Los_Angeles',33.9416,-118.4085),
  ('ORD','KORD','O''Hare International','Chicago','US','America/Chicago',41.9742,-87.9073),
  ('DFW','KDFW','Dallas/Fort Worth International','Dallas','US','America/Chicago',32.8998,-97.0403),
  ('DEN','KDEN','Denver International','Denver','US','America/Denver',39.8561,-104.6737),
  ('SFO','KSFO','San Francisco International','San Francisco','US','America/Los_Angeles',37.6213,-122.3790),
  ('SEA','KSEA','Seattle-Tacoma International','Seattle','US','America/Los_Angeles',47.4502,-122.3088),
  ('MIA','KMIA','Miami International','Miami','US','America/New_York',25.7959,-80.2870),
  ('BOS','KBOS','Boston Logan International','Boston','US','America/New_York',42.3656,-71.0096),
  ('PHX','KPHX','Phoenix Sky Harbor International','Phoenix','US','America/Phoenix',33.4342,-112.0116),
  ('IAH','KIAH','George Bush Intercontinental','Houston','US','America/Chicago',29.9902,-95.3368),
  ('IAD','KIAD','Washington Dulles International','Washington','US','America/New_York',38.9531,-77.4565),
  ('DCA','KDCA','Ronald Reagan National','Washington','US','America/New_York',38.8512,-77.0402),
  ('MCO','KMCO','Orlando International','Orlando','US','America/New_York',28.4312,-81.3081),
  ('LAS','KLAS','Harry Reid International','Las Vegas','US','America/Los_Angeles',36.0840,-115.1537),
  ('MSP','KMSP','Minneapolis-St. Paul International','Minneapolis','US','America/Chicago',44.8848,-93.2223),
  ('DTW','KDTW','Detroit Metropolitan Wayne County','Detroit','US','America/New_York',42.2162,-83.3554),
  ('PHL','KPHL','Philadelphia International','Philadelphia','US','America/New_York',39.8744,-75.2424),
  ('SAN','KSAN','San Diego International','San Diego','US','America/Los_Angeles',32.7338,-117.1933),
  ('CLT','KCLT','Charlotte Douglas International','Charlotte','US','America/New_York',35.2144,-80.9473),
  ('SLC','KSLC','Salt Lake City International','Salt Lake City','US','America/Denver',40.7899,-111.9791),
  ('AUS','KAUS','Austin-Bergstrom International','Austin','US','America/Chicago',30.1975,-97.6664),
  ('LHR','EGLL','Heathrow','London','GB','Europe/London',51.4700,-0.4543),
  ('LGW','EGKK','Gatwick','London','GB','Europe/London',51.1537,-0.1821),
  ('CDG','LFPG','Charles de Gaulle','Paris','FR','Europe/Paris',49.0097,2.5479),
  ('AMS','EHAM','Amsterdam Schiphol','Amsterdam','NL','Europe/Amsterdam',52.3105,4.7683),
  ('FRA','EDDF','Frankfurt','Frankfurt','DE','Europe/Berlin',50.0379,8.5622),
  ('MUC','EDDM','Munich','Munich','DE','Europe/Berlin',48.3537,11.7750),
  ('MAD','LEMD','Adolfo Suárez Madrid-Barajas','Madrid','ES','Europe/Madrid',40.4839,-3.5680),
  ('BCN','LEBL','Barcelona-El Prat','Barcelona','ES','Europe/Madrid',41.2974,2.0833),
  ('FCO','LIRF','Leonardo da Vinci-Fiumicino','Rome','IT','Europe/Rome',41.8003,12.2389),
  ('IST','LTFM','Istanbul','Istanbul','TR','Europe/Istanbul',41.2753,28.7519),
  ('DXB','OMDB','Dubai International','Dubai','AE','Asia/Dubai',25.2532,55.3657),
  ('DOH','OTHH','Hamad International','Doha','QA','Asia/Qatar',25.2731,51.6080),
  ('SIN','WSSS','Changi','Singapore','SG','Asia/Singapore',1.3644,103.9915),
  ('HKG','VHHH','Hong Kong International','Hong Kong','HK','Asia/Hong_Kong',22.3080,113.9185),
  ('NRT','RJAA','Narita International','Tokyo','JP','Asia/Tokyo',35.7720,140.3929),
  ('HND','RJTT','Tokyo Haneda','Tokyo','JP','Asia/Tokyo',35.5494,139.7798),
  ('ICN','RKSI','Incheon International','Seoul','KR','Asia/Seoul',37.4602,126.4407),
  ('PEK','ZBAA','Beijing Capital','Beijing','CN','Asia/Shanghai',40.0801,116.5846),
  ('PVG','ZSPD','Shanghai Pudong','Shanghai','CN','Asia/Shanghai',31.1443,121.8083),
  ('SYD','YSSY','Sydney Kingsford Smith','Sydney','AU','Australia/Sydney',-33.9399,151.1753),
  ('MEL','YMML','Melbourne','Melbourne','AU','Australia/Melbourne',-37.6690,144.8410),
  ('YYZ','CYYZ','Toronto Pearson','Toronto','CA','America/Toronto',43.6777,-79.6248),
  ('YVR','CYVR','Vancouver International','Vancouver','CA','America/Vancouver',49.1939,-123.1844),
  ('GRU','SBGR','São Paulo-Guarulhos','São Paulo','BR','America/Sao_Paulo',-23.4356,-46.4731),
  ('MEX','MMMX','Mexico City','Mexico City','MX','America/Mexico_City',19.4361,-99.0719)
on conflict (iata_code) do nothing;

-- ============================================================================
-- In-app account deletion  (Apple 5.1.1(v) + Google Play requirement)
-- ============================================================================
-- Deletes the CALLER's auth user. FK `on delete cascade` from profiles →
-- auth.users then removes their profile and every owned row (flights,
-- conversations, messages, blocks, reports, verification_requests,
-- location_shares). Storage objects don't cascade, so clean those first.
-- SECURITY DEFINER runs as the function owner (postgres), which may delete
-- from auth.users; callers can only ever delete themselves (auth.uid()).
create or replace function public.delete_account()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'not authenticated';
  end if;

  -- best-effort: remove the user's files from both buckets
  delete from storage.objects
   where bucket_id in ('avatars', 'id-documents')
     and (storage.foldername(name))[1] = uid::text;

  -- delete the auth user → cascades to public.profiles and all owned rows
  delete from auth.users where id = uid;
end $$;

revoke all on function public.delete_account() from public, anon;
grant execute on function public.delete_account() to authenticated;

-- ============================================================================
-- Admin review of ID verification + stop users verifying themselves
-- ============================================================================
-- 1. Users could set their own profiles.verified / is_banned, or set their own
--    verification request to 'approved'. Both are closed here.
-- 2. Admins (rows in public.admins) can list requests, view ID photos and
--    approve / reject through the /admin page of the web app.
--
-- Safe to re-run. Works with app builds already installed: they only write the
-- columns allowed below.
--
-- MAKE AN ACCOUNT AN ADMIN (SQL Editor; the account must already exist, and the
-- statement returns one row when it worked):
--
--   insert into public.admins (user_id)
--   select id from auth.users where lower(email) = lower('OWNER_EMAIL_HERE')
--   returning user_id;
--
-- Remove one: delete from public.admins where user_id = '<user id>';

-- 1. Who is an admin ---------------------------------------------------------
-- Its own table, not a column on profiles: every signed-in user can read
-- profiles. RLS with no policies and no grants means no client can read or
-- change this table; only the SQL Editor / service role can.
create table if not exists public.admins (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.admins enable row level security;
revoke all on public.admins from public, anon, authenticated;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- 2. profiles: users may write only their own descriptive fields --------------
-- verified, verification_status and is_banned are left out, and any column added
-- later is locked until it is granted here.
revoke insert, update on public.profiles from anon, authenticated;
grant insert (id, display_name, avatar_url, bio, role, company, industry, intent,
              linkedin_url, home_airport, current_airport, present_until)
  on public.profiles to authenticated;
grant update (display_name, avatar_url, bio, role, company, industry, intent,
              linkedin_url, home_airport, current_airport, present_until)
  on public.profiles to authenticated;

-- 3. verification_requests: users may only (re)submit their own as pending ----
revoke insert, update, delete on public.verification_requests from anon, authenticated;
grant insert (user_id, document_url, status, reviewed_by, reviewed_at, rejection_reason),
      update (user_id, document_url, status, reviewed_by, reviewed_at, rejection_reason)
  on public.verification_requests to authenticated;

drop policy if exists vr_manage_own on public.verification_requests;
drop policy if exists vr_select_own on public.verification_requests;
create policy vr_select_own on public.verification_requests for select to authenticated
  using (auth.uid() = user_id);

-- The document must be in the user's own folder, so nobody can submit a photo
-- that belongs to someone else.
drop policy if exists vr_insert_own on public.verification_requests;
create policy vr_insert_own on public.verification_requests for insert to authenticated
  with check (
    auth.uid() = user_id
    and status = 'pending'
    and reviewed_by is null and reviewed_at is null and rejection_reason is null
    and split_part(document_url, '/', 1) = auth.uid()::text
  );
drop policy if exists vr_update_own on public.verification_requests;
create policy vr_update_own on public.verification_requests for update to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and status = 'pending'
    and reviewed_by is null and reviewed_at is null and rejection_reason is null
    and split_part(document_url, '/', 1) = auth.uid()::text
  );

-- created_at is shown as the submitted date, so a resubmission restarts it.
create or replace function public.tg_verification_resubmitted()
returns trigger language plpgsql as $$
begin
  if new.status = 'pending'
     and (old.status is distinct from 'pending' or new.document_url is distinct from old.document_url) then
    new.created_at := now();
  end if;
  return new;
end $$;
drop trigger if exists verification_resubmitted on public.verification_requests;
create trigger verification_resubmitted before update on public.verification_requests
  for each row execute function public.tg_verification_resubmitted();

-- Let a reviewer's own account be deleted; the review itself stays.
alter table public.verification_requests
  drop constraint if exists verification_requests_reviewed_by_fkey;
alter table public.verification_requests
  add constraint verification_requests_reviewed_by_fkey
  foreign key (reviewed_by) references auth.users(id) on delete set null;

-- 4. Admin functions ---------------------------------------------------------
-- Pending first (oldest at the top), then reviewed (newest at the top).
create or replace function public.admin_list_verifications(
  p_status public.verification_status default null,
  p_search text default null
)
returns table (
  id               uuid,
  display_name     text,
  email            text,
  document_url     text,
  status           public.verification_status,
  rejection_reason text,
  submitted_at     timestamptz,
  reviewed_at      timestamptz
)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare q text := lower(trim(coalesce(p_search, '')));
begin
  if not public.is_admin() then
    raise exception 'admins only' using errcode = '42501';
  end if;
  return query
    select r.id, p.display_name, u.email::text, r.document_url, r.status,
           r.rejection_reason, r.created_at, r.reviewed_at
      from public.verification_requests r
      join public.profiles p on p.id = r.user_id
      join auth.users u on u.id = r.user_id
     where (p_status is null or r.status = p_status)
       and (q = '' or strpos(lower(u.email::text), q) > 0 or strpos(lower(p.display_name), q) > 0)
     order by (r.status = 'pending') desc,
              case when r.status = 'pending' then r.created_at end asc,
              r.reviewed_at desc nulls last,
              r.id
     limit 100;
end $$;

-- p_document_url and p_current_status are what the admin was looking at. If the
-- user resubmitted, or another admin decided, in the meantime, nothing changes.
-- Updating the status fires tg_apply_verification, which updates the profile.
create or replace function public.admin_review_verification(
  p_request_id     uuid,
  p_decision       public.verification_status,
  p_document_url   text,
  p_current_status public.verification_status,
  p_reason         text default null
)
returns void language plpgsql security definer set search_path = public as $$
declare reason text := nullif(trim(coalesce(p_reason, '')), '');
begin
  if not public.is_admin() then
    raise exception 'admins only' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('approved', 'rejected') or p_decision = p_current_status then
    raise exception 'invalid decision' using errcode = '22023';
  end if;
  if p_decision = 'rejected' and reason is null then
    raise exception 'a rejection needs a reason' using errcode = '22023';
  end if;
  if char_length(reason) > 500 then
    raise exception 'the reason is too long (500 characters at most)' using errcode = '22023';
  end if;

  update public.verification_requests
     set status = p_decision,
         rejection_reason = case when p_decision = 'rejected' then reason end,
         reviewed_at = now(),
         reviewed_by = auth.uid()
   where id = p_request_id
     and document_url = p_document_url
     and status = p_current_status;
  if not found then
    raise exception 'this request changed since you opened it' using errcode = 'P0002';
  end if;
end $$;

revoke all on function public.admin_list_verifications(public.verification_status, text) from public, anon;
revoke all on function public.admin_review_verification(uuid, public.verification_status, text, public.verification_status, text) from public, anon;
grant execute on function public.admin_list_verifications(public.verification_status, text) to authenticated;
grant execute on function public.admin_review_verification(uuid, public.verification_status, text, public.verification_status, text) to authenticated;

-- 5. ID photos: admins may read them (needed to create short-lived signed URLs).
-- The bucket stays private.
drop policy if exists iddocs_read_admin on storage.objects;
create policy iddocs_read_admin on storage.objects for select to authenticated
  using (bucket_id = 'id-documents' and public.is_admin());

-- ============================================================================
-- Show "Under review" after an ID is submitted
-- ============================================================================
-- Both apps read profiles.verification_status, but nothing ever set it to
-- 'pending': a first upload still showed "Not verified", and a resubmission
-- still showed "Verification rejected". Users can't write that column, so the
-- trigger on verification_requests does it.
--
-- A user who is already verified and submits again keeps profiles.verified and
-- their status: only an admin's decision on the new ID changes them.
--
-- Run after 20261226000000_admin_verification.sql. Safe to re-run.

create or replace function public.tg_apply_verification()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'pending' then
    update public.profiles set verification_status = 'pending'
     where id = new.user_id and not verified and verification_status <> 'pending';
  elsif tg_op = 'UPDATE' then   -- a decision only counts on an existing request
    if new.status = 'approved' and old.status is distinct from 'approved' then
      update public.profiles set verified = true, verification_status = 'approved' where id = new.user_id;
    elsif new.status = 'rejected' and old.status is distinct from 'rejected' then
      update public.profiles set verified = false, verification_status = 'rejected' where id = new.user_id;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists verification_apply on public.verification_requests;
create trigger verification_apply after insert or update on public.verification_requests
  for each row execute function public.tg_apply_verification();

-- Requests that were already waiting for a review.
update public.profiles p set verification_status = 'pending'
  from public.verification_requests r
 where r.user_id = p.id and r.status = 'pending'
   and not p.verified and p.verification_status <> 'pending';

-- ============================================================================
-- Discover: verified people only, and no private fields; flight checks
-- ============================================================================
-- 1. discover_at_airport() listed unverified users and returned whole profile
--    rows. It now lists verified users and returns only what a card shows.
-- 2. Any signed-in user could read every profile and every flight directly.
--    Now: your own, plus the profiles of people you have a conversation with.
-- 3. Flights are checked when they're saved: known airports, arrival after
--    departure, not already over.
-- 4. Deleting a flight updates where you appear in Discover.
--
-- Safe to re-run. Works with app builds already installed: both apps show the
-- error messages below as they are, and treat the removed fields as empty.

-- 1. Discover ----------------------------------------------------------------
-- The return type changes, so it has to be dropped first.
drop function if exists public.discover_at_airport();
create function public.discover_at_airport()
returns table (
  id              uuid,
  display_name    text,
  avatar_url      text,
  bio             text,
  role            text,
  company         text,
  industry        text,
  intent          public.networking_intent,
  current_airport text,
  verified        boolean
)
language sql stable security definer set search_path = public as $$
  select p.id, p.display_name, p.avatar_url, p.bio, p.role, p.company,
         p.industry, p.intent, p.current_airport, p.verified
  from public.profiles p
  join public.profiles me on me.id = auth.uid()
  where p.id <> auth.uid()
    and p.verified
    and p.is_banned = false
    and me.current_airport is not null
    and p.current_airport = me.current_airport
    and (p.present_until is null or p.present_until > now())
    and not exists (select 1 from public.blocks b
                    where (b.blocker_id = auth.uid() and b.blocked_id = p.id)
                       or (b.blocker_id = p.id and b.blocked_id = auth.uid()))
  order by p.last_seen_at desc;
$$;
revoke all on function public.discover_at_airport() from public, anon;
grant execute on function public.discover_at_airport() to authenticated;

-- 2. Who can read profiles and flights ---------------------------------------
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated using (
  id = auth.uid()
  or exists (select 1 from public.conversations c
             where (c.user_a_id = auth.uid() and c.user_b_id = profiles.id)
                or (c.user_b_id = auth.uid() and c.user_a_id = profiles.id))
);

-- flights_write_own already lets users read their own.
drop policy if exists flights_read on public.flights;

-- 3. Flight checks -----------------------------------------------------------
create or replace function public.tg_check_flight()
returns trigger language plpgsql security definer set search_path = public as $$
declare code text;
begin
  new.departure_airport := upper(trim(new.departure_airport));
  new.arrival_airport   := upper(trim(new.arrival_airport));
  new.layover_airport   := nullif(upper(trim(new.layover_airport)), '');

  foreach code in array array_remove(
    array[new.departure_airport, new.arrival_airport, new.layover_airport], null)
  loop
    if not exists (select 1 from public.airports where iata_code = code) then
      raise exception '"%" isn''t an airport FlyBye knows. Use a 3-letter code, like JFK.', code
        using errcode = '22023';
    end if;
  end loop;

  if new.departure_airport = new.arrival_airport then
    raise exception 'From and To can''t be the same airport.' using errcode = '22023';
  end if;
  if new.arrival_time <= new.departure_time then
    raise exception 'Arrival has to be after departure.' using errcode = '22023';
  end if;
  -- By arrival, not departure: people add flights while already on their way.
  if new.arrival_time <= now() then
    raise exception 'This flight has already landed. Check the dates.' using errcode = '22023';
  end if;
  return new;
end $$;

drop trigger if exists flights_check on public.flights;
create trigger flights_check
  before insert or update of departure_airport, arrival_airport, layover_airport,
                             departure_time, arrival_time
  on public.flights
  for each row execute function public.tg_check_flight();

-- 4. Presence after deleting a flight ----------------------------------------
-- Falls back to the most recently added flight that isn't over, or to nowhere.
-- Only for users deleting their own: the demo seed script (service role)
-- replaces flights but sets a longer presence itself.
create or replace function public.tg_flight_deleted()
returns trigger language plpgsql security definer set search_path = public as $$
declare next_flight public.flights;
begin
  if auth.uid() is distinct from old.user_id then return null; end if;

  select * into next_flight from public.flights
   where user_id = old.user_id and arrival_time > now()
   order by created_at desc limit 1;

  update public.profiles
     set current_airport = coalesce(next_flight.layover_airport, next_flight.departure_airport),
         present_until   = next_flight.arrival_time
   where id = old.user_id;
  return null;
end $$;

drop trigger if exists flight_deleted on public.flights;
create trigger flight_deleted after delete on public.flights
  for each row execute function public.tg_flight_deleted();

-- ============================================================================
-- LinkedIn links: only linkedin.com/in/... profiles
-- ============================================================================
-- profiles.linkedin_url took any text, including "javascript:alert(1)".
-- 1. Clears saved values that aren't a LinkedIn profile link.
-- 2. Checks the link whenever it's saved, and stores it as https://...
--    ("linkedin.com/in/ana" is fine to type). Blank means no link.
--
-- Safe to re-run. Works with app builds already installed: both apps show the
-- error message below as it is.
-- Keep the pattern the same as flybye-webapp/src/lib/linkedin.ts and
-- flybye-app/lib/core/linkedin.dart.

update public.profiles set linkedin_url = null
 where linkedin_url is not null
   and trim(linkedin_url) !~* '^(https?://)?([a-z0-9-]+\.)?linkedin\.com/in/[^\s/?#]+\S*$';

create or replace function public.tg_check_linkedin()
returns trigger language plpgsql set search_path = public as $$
begin
  new.linkedin_url := nullif(trim(new.linkedin_url), '');
  if new.linkedin_url is null then return new; end if;

  if new.linkedin_url !~* '^(https?://)?([a-z0-9-]+\.)?linkedin\.com/in/[^\s/?#]+\S*$' then
    raise exception 'Use your LinkedIn profile link, like https://linkedin.com/in/you.'
      using errcode = '22023';
  end if;
  new.linkedin_url := 'https://' || regexp_replace(new.linkedin_url, '^https?://', '', 'i');
  return new;
end $$;

drop trigger if exists profiles_check_linkedin on public.profiles;
create trigger profiles_check_linkedin
  before insert or update of linkedin_url on public.profiles
  for each row execute function public.tg_check_linkedin();

-- Saves the remaining links again so they're all stored as https://...
update public.profiles set linkedin_url = linkedin_url where linkedin_url is not null;

-- ============================================================================
-- Blocks work both ways; live location only for people you're talking to
-- ============================================================================
-- 1. messages_insert looked up public.blocks as the sender, but people can only
--    see the blocks they made themselves. So the person who was blocked could
--    keep sending, and the messages arrived. The check now sees every block.
-- 2. After a block, the conversation, its messages and the other profile are
--    hidden from both people. The rows stay, as evidence for reports, and come
--    back if the block is removed.
-- 3. Any signed-in user could read every active location share. Now only people
--    who share a conversation, with no block between them, can.
-- 4. The web app never managed to stop sharing when it was closed. Shares still
--    marked active without a sign of life (the apps send one every minute) are
--    switched off.
--
-- Safe to re-run. Works with app builds already installed: a hidden
-- conversation is simply missing from their list, and sending to someone who
-- blocked you fails the way it already did for the person who blocked.

-- Not in `public`, so the API can't call it: nobody can ask "did X block me?".
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated;

create or replace function private.blocked_with(other uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.blocks b
    where (b.blocker_id = (select auth.uid()) and b.blocked_id = other)
       or (b.blocker_id = other and b.blocked_id = (select auth.uid()))
  );
$$;
revoke all on function private.blocked_with(uuid) from public;
grant execute on function private.blocked_with(uuid) to authenticated;

-- messages_select and profiles_select look the conversation up under this
-- policy, so they follow it.
drop policy if exists conversations_select on public.conversations;
create policy conversations_select on public.conversations for select to authenticated
  using (
    (auth.uid() = user_a_id and not private.blocked_with(user_b_id))
    or (auth.uid() = user_b_id and not private.blocked_with(user_a_id))
  );

drop policy if exists messages_insert on public.messages;
create policy messages_insert on public.messages for insert to authenticated with check (
  auth.uid() = sender_id
  and exists (select 1 from public.profiles p where p.id = auth.uid() and p.verified = true)
  and exists (
    select 1 from public.conversations c
    where c.id = conversation_id
      and ((auth.uid() = c.user_a_id and not private.blocked_with(c.user_b_id))
        or (auth.uid() = c.user_b_id and not private.blocked_with(c.user_a_id)))
  )
);

drop policy if exists ls_read_active on public.location_shares;
create policy ls_read_active on public.location_shares for select to authenticated using (
  is_active
  and not private.blocked_with(user_id)
  and exists (
    select 1 from public.conversations c
    where (c.user_a_id = auth.uid() and c.user_b_id = location_shares.user_id)
       or (c.user_b_id = auth.uid() and c.user_a_id = location_shares.user_id)
  )
);

update public.location_shares set is_active = false
 where is_active and last_seen_at < now() - interval '10 minutes';

-- ============================================================================
-- Display names can't imitate FlyBye staff or the verified badge
-- ============================================================================
-- 1. display_name_problem(name) says what's wrong with a name, or null. The web
--    sign-up form calls it, so the rule and its wording live only here.
-- 2. Saving such a name fails with that message. Both apps show it as it is.
-- 3. Signing up never fails because of a name (admin@company.com would become
--    "admin"): the name is left blank instead. Both apps show a blank name as
--    "Professional" until the user sets one.
-- 4. Existing names that break the rule are blanked. To see them first:
--      select id, display_name from public.profiles
--       where public.display_name_problem(display_name) is not null;
--
-- Accounts in public.admins may use any name.
-- Safe to re-run.

create or replace function public.display_name_problem(name text)
returns text language plpgsql immutable set search_path = '' as $$
declare
  badge constant text := 'Your name can''t include a check mark or "verified". The badge appears once your ID is approved.';
  staff constant text := 'That name looks like a FlyBye staff account. Use your own name.';
  plain text;
  variant text;
  words text;     -- lowercase a-z words, one space between them
  squashed text;  -- the same without spaces
begin
  if name ~ '[✓✔✅☑🗸🗹√⍻🮱]' then return badge; end if;

  -- Fancy, accented and invisible characters, then letters of other alphabets
  -- that look like Latin ones.
  plain := normalize(name, NFKD);
  plain := regexp_replace(plain, '[\u0300-\u036f\u00ad\u200b-\u200f\u2060-\u2064\ufe00-\ufe0f\ufeff]', '', 'g');
  plain := translate(plain,
    'АВЕКМНОРСТУХІЈЅавекорсухіјѕԁһӏ' || 'ΑΒΕΖΗΙΚΜΝΟΡΤΥΧαεικνορτυγ' || 'ıøłđ' || 'ᴀʙᴄᴅᴇꜰɢʜɪᴋʟᴍɴᴏᴘʀꜱᴛᴜᴠʏᴢ',
    'abekmhopctyxijsabekopcyxijsdhl' || 'abezhikmnoptyxaeikvoptuy' || 'iold' || 'abcdefghiklmnoprstuvyz');
  plain := lower(plain);

  -- Digits and symbols standing in for letters (Adm1n), then just added (Admin1).
  foreach variant in array array[
    translate(plain, '013457@$!|', 'oieastasii'),
    regexp_replace(plain, '[0-9]', ' ', 'g')
  ] loop
    words := regexp_replace(variant, '[^a-z]+', ' ', 'g');
    squashed := replace(words, ' ', '');

    if words ~ 'f[il]ybye' or words ~ '\mf ?[il] ?y ?b ?y ?e(?!r)' then return staff; end if;
    if squashed ~ 'ver[il]f[il]ed' then return badge; end if;
    -- These words anywhere, as whole words: "Badminton" is fine.
    if words ~ '\m(adm[il]n(istrator)?s?|moderators?|support|helpdesk)\M' then return staff; end if;
    -- These only when there's nothing else: Staff is a real surname.
    if squashed ~ '^(the)?(adm[il]n(istrator)?s?|moderators?|mods?|support|staff|team|official|system|security|help|helpdesk|customer|service|trust(and)?safety)+$' then
      return staff;
    end if;
  end loop;
  return null;
end $$;
revoke all on function public.display_name_problem(text) from public;
grant execute on function public.display_name_problem(text) to anon, authenticated, service_role;

create or replace function public.tg_check_display_name()
returns trigger language plpgsql security definer set search_path = public as $$
declare problem text := public.display_name_problem(new.display_name);
begin
  if problem is not null and not exists (select 1 from public.admins where user_id = new.id) then
    raise exception '%', problem using errcode = '22023';
  end if;
  return new;
end $$;

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare name text := coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email,'@',1));
begin
  if public.display_name_problem(name) is not null then name := ''; end if;
  insert into public.profiles (id, display_name) values (new.id, name)
  on conflict (id) do nothing;
  return new;
end $$;

update public.profiles set display_name = ''
 where public.display_name_problem(display_name) is not null
   and id not in (select user_id from public.admins);

drop trigger if exists profiles_check_display_name on public.profiles;
create trigger profiles_check_display_name
  before insert or update of display_name on public.profiles
  for each row execute function public.tg_check_display_name();

-- ============================================================================
-- Airport search (the time zones in 20261231020000 are for the airports added by
-- 20261226020000, which isn't in this file; the 50 above have theirs)
-- ============================================================================
-- Search ------------------------------------------------------------------
-- By code, city or name, ignoring case and accents. An exact code comes first,
-- then cities, then airport names; big airports before small ones.
create or replace function public.search_airports(q text)
returns table (iata_code text, name text, city text, country text, timezone text)
language sql stable set search_path = public as $$
  with input as (
    select lower(regexp_replace(normalize(trim(q), NFD), '[\u0300-\u036f]', '', 'g')) as term
  ), plain as (
    select a.*,
           lower(regexp_replace(normalize(a.city, NFD), '[\u0300-\u036f]', '', 'g')) as plain_city,
           lower(regexp_replace(normalize(a.name, NFD), '[\u0300-\u036f]', '', 'g')) as plain_name
    from public.airports a
  )
  select p.iata_code, p.name, p.city, p.country, p.timezone
  from plain p, input i
  where i.term <> ''
    and (starts_with(lower(p.iata_code), i.term)
         or starts_with(p.plain_city, i.term)
         or strpos(' ' || p.plain_city, ' ' || i.term) > 0
         or strpos(' ' || p.plain_name, ' ' || i.term) > 0)
  order by lower(p.iata_code) = i.term desc,
           starts_with(p.plain_city, i.term) desc,
           starts_with(lower(p.iata_code), i.term) desc,
           p.name ~* 'heliport|seaplane',
           p.name ilike '%international%' desc,
           p.city, p.name
  limit 8;
$$;
grant execute on function public.search_airports(text) to anon, authenticated;

-- ============================================================================
-- Flight rules: one flight each, presence from the flight, stricter checks
-- ============================================================================
-- 1. More flight checks: flight number, layover, length, how far ahead.
-- 2. One flight per person: saving a new one replaces the old one.
-- 3. The database works out where you appear in Discover from your flight.
--    Without a layover you leave at departure; with one you stay listed at the
--    layover airport until you land.
-- 4. The home airport has to be a real one.
--
-- Safe to re-run. Changes no existing rows. Installed app builds keep working:
-- they already replace the old flight and show the messages below, and the
-- presence they send (until arrival) is corrected here.

-- 1. Flight checks -----------------------------------------------------------
create or replace function public.tg_check_flight()
returns trigger language plpgsql security definer set search_path = public as $$
declare code text;
begin
  new.departure_airport := upper(trim(new.departure_airport));
  new.arrival_airport   := upper(trim(new.arrival_airport));
  new.layover_airport   := nullif(upper(trim(new.layover_airport)), '');
  new.flight_number     := nullif(upper(regexp_replace(new.flight_number, '[\s-]', '', 'g')), '');
  if new.layover_airport is null then new.layover_duration_minutes := null; end if;

  foreach code in array array_remove(
    array[new.departure_airport, new.arrival_airport, new.layover_airport], null)
  loop
    if not exists (select 1 from public.airports where iata_code = code) then
      raise exception '"%" isn''t an airport FlyBye knows. Use a 3-letter code, like JFK.', code
        using errcode = '22023';
    end if;
  end loop;

  -- An airline code (AA, U2, 9W or BAW), up to 4 digits, sometimes a letter.
  if new.flight_number !~ '^([A-Z]{2,3}|[A-Z][0-9]|[0-9][A-Z])[0-9]{1,4}[A-Z]?$' then
    raise exception 'That doesn''t look like a flight number. Use one like AA 1234, or leave it empty.'
      using errcode = '22023';
  end if;
  if new.departure_airport = new.arrival_airport then
    raise exception 'From and To can''t be the same airport.' using errcode = '22023';
  end if;
  if new.layover_airport in (new.departure_airport, new.arrival_airport) then
    raise exception 'The layover has to be at a different airport from From and To.' using errcode = '22023';
  end if;
  if new.layover_duration_minutes not between 15 and 1440 then
    raise exception 'A layover has to be between 15 minutes and 24 hours (1440 minutes).' using errcode = '22023';
  end if;
  if new.arrival_time <= new.departure_time then
    raise exception 'Arrival has to be after departure.' using errcode = '22023';
  end if;
  if new.arrival_time < new.departure_time + interval '15 minutes' then
    raise exception 'A flight has to be at least 15 minutes long. Check the times.' using errcode = '22023';
  end if;
  -- By arrival, not departure: people add flights while already on their way.
  if new.arrival_time <= now() then
    raise exception 'This flight has already landed. Check the dates.' using errcode = '22023';
  end if;
  if new.departure_time > now() + interval '1 year' then
    raise exception 'You can add flights up to a year ahead. Check the dates.' using errcode = '22023';
  end if;
  return new;
end $$;

drop trigger if exists flights_check on public.flights;
create trigger flights_check
  before insert or update of flight_number, departure_airport, arrival_airport, layover_airport,
                             layover_duration_minutes, departure_time, arrival_time
  on public.flights
  for each row execute function public.tg_check_flight();

-- 2. One flight per person ---------------------------------------------------
create or replace function public.tg_replace_flight()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- Two saves at once wait for each other here, so one flight is left.
  perform 1 from public.profiles where id = new.user_id for update;
  -- Already replaced by another row of the same insert.
  if not exists (select 1 from public.flights where id = new.id) then return null; end if;
  delete from public.flights where user_id = new.user_id and id <> new.id;
  return null;
end $$;

drop trigger if exists flight_replaces_old on public.flights;
create trigger flight_replaces_old after insert on public.flights
  for each row execute function public.tg_replace_flight();

-- 3. Presence ----------------------------------------------------------------
-- Whatever a user's app sends as their presence, the flight decides. Only for
-- users changing their own: the demo seed script (service role) sets a longer
-- presence itself.
create or replace function public.tg_presence_from_flight()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is distinct from new.id then return new; end if;

  new.current_airport := null;
  new.present_until   := null;
  select coalesce(f.layover_airport, f.departure_airport),
         case when f.layover_airport is null then f.departure_time else f.arrival_time end
    into new.current_airport, new.present_until
    from public.flights f
   where f.user_id = new.id and f.arrival_time > now()
   order by f.created_at desc limit 1;
  return new;
end $$;

drop trigger if exists profiles_presence on public.profiles;
create trigger profiles_presence
  before insert or update of current_airport, present_until on public.profiles
  for each row execute function public.tg_presence_from_flight();

create or replace function public.tg_flight_changed()
returns trigger language plpgsql security definer set search_path = public as $$
declare owner uuid := case when tg_op = 'DELETE' then old.user_id else new.user_id end;
begin
  if auth.uid() is distinct from owner then return null; end if;
  -- profiles_presence, above, fills in the real values.
  update public.profiles set current_airport = null, present_until = null where id = owner;
  return null;
end $$;

drop trigger if exists flight_deleted on public.flights;
drop function if exists public.tg_flight_deleted();
drop trigger if exists flight_sets_presence on public.flights;
create trigger flight_sets_presence after insert or update or delete on public.flights
  for each row execute function public.tg_flight_changed();

-- 4. Home airport ------------------------------------------------------------
-- Only when it changes, so an old unknown code doesn't block other edits.
create or replace function public.tg_check_home_airport()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.home_airport is not distinct from old.home_airport then return new; end if;
  new.home_airport := nullif(upper(trim(new.home_airport)), '');
  if new.home_airport is not null
     and not exists (select 1 from public.airports where iata_code = new.home_airport) then
    raise exception 'Home airport: "%" isn''t an airport FlyBye knows. Use a 3-letter code, like JFK.', new.home_airport
      using errcode = '22023';
  end if;
  return new;
end $$;

drop trigger if exists profiles_check_home_airport on public.profiles;
create trigger profiles_check_home_airport
  before insert or update of home_airport on public.profiles
  for each row execute function public.tg_check_home_airport();

-- ============================================================================
-- Chat: latest-message order and unread counts
-- ============================================================================
-- 1. conversations.last_message_at was never set for messages people send: the
--    trigger ran as the sender, who may not update conversations. So the list
--    on web and mobile wasn't sorted by latest message.
-- 2. unread_counts() gives the signed-in user's unread messages per
--    conversation. Conversations hidden by a block don't count.
-- 3. Existing rows: fills in last_message_at, and marks a message read if its
--    recipient wrote back later (the web app never managed to mark any).
--
-- Meant to run once: a second run could mark a message read that arrived while
-- its recipient's own reply was waiting for a connection.
-- App builds already installed need no change: their list gets
-- the right order, and they already mark messages read when a chat is opened.

create or replace function public.tg_bump_conversation()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- created_at can be chosen by the sender, so a time in the future counts as
  -- now, and an older one doesn't move the conversation back.
  update public.conversations
     set last_message_at = greatest(last_message_at, least(new.created_at, now()))
   where id = new.conversation_id;
  return new;
end $$;

create index if not exists messages_unread_idx on public.messages (conversation_id) where read_at is null;

-- Runs as the caller, so the row policies decide what counts.
create or replace function public.unread_counts()
returns table (conversation_id uuid, unread bigint)
language sql stable set search_path = '' as $$
  select m.conversation_id, count(*)
    from public.conversations c
    join public.messages m on m.conversation_id = c.id
   where (select auth.uid()) in (c.user_a_id, c.user_b_id)
     and m.sender_id <> (select auth.uid())
     and m.read_at is null
   group by m.conversation_id;
$$;
revoke all on function public.unread_counts() from public, anon;
grant execute on function public.unread_counts() to authenticated;

update public.conversations c set last_message_at = latest.at
  from (select conversation_id, least(max(created_at), now()) as at from public.messages group by 1) latest
 where latest.conversation_id = c.id and c.last_message_at is distinct from latest.at;

update public.messages m set read_at = reply.at
  from (select conversation_id, sender_id, max(created_at) as at from public.messages group by 1, 2) reply
 where m.read_at is null
   and reply.conversation_id = m.conversation_id
   and reply.sender_id <> m.sender_id
   and reply.at > m.created_at;

-- ============================================================================
-- Discover lists complete profiles only; no blank display names
-- ============================================================================
-- 1. discover_at_airport() leaves out anyone without a name, headshot, role or
--    company. They can still use the app, and are listed as soon as they add
--    them. To see who that hides:
--      select id from public.profiles
--       where verified and (public.is_blank(display_name) or public.is_blank(avatar_url)
--                           or public.is_blank(role) or public.is_blank(company));
-- 2. Users can't save a blank display name. Signing up can still leave it blank
--    (see tg_check_display_name in 20261231010000_fake_names.sql).
--
-- Changes no existing rows. Safe to re-run. App builds already installed keep
-- working: they already ask for a name, and show the error message as it is.
-- They don't tell people why they aren't listed; the web app does.

-- Nothing visible: empty, spaces, or only invisible characters.
-- Keep the same as isBlank() in flybye-webapp/src/lib/profile.ts.
create or replace function public.is_blank(value text)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(value, '') ~ '^[\s\u0001-\u0020\u007f-\u00a0\u00ad\u034f\u061c\u115f\u1160\u1680\u17b4\u17b5\u180b-\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\u3164\ufe00-\ufe0f\ufeff\uffa0]*$';
$$;
revoke all on function public.is_blank(text) from public, anon, authenticated;

create or replace function public.discover_at_airport()
returns table (
  id              uuid,
  display_name    text,
  avatar_url      text,
  bio             text,
  role            text,
  company         text,
  industry        text,
  intent          public.networking_intent,
  current_airport text,
  verified        boolean
)
language sql stable security definer set search_path = public as $$
  select p.id, p.display_name, p.avatar_url, p.bio, p.role, p.company,
         p.industry, p.intent, p.current_airport, p.verified
  from public.profiles p
  join public.profiles me on me.id = auth.uid()
  where p.id <> auth.uid()
    and p.verified
    and p.is_banned = false
    and me.current_airport is not null
    and p.current_airport = me.current_airport
    and (p.present_until is null or p.present_until > now())
    and not public.is_blank(p.display_name)
    and not public.is_blank(p.avatar_url)
    and not public.is_blank(p.role)
    and not public.is_blank(p.company)
    and not exists (select 1 from public.blocks b
                    where (b.blocker_id = auth.uid() and b.blocked_id = p.id)
                       or (b.blocker_id = p.id and b.blocked_id = auth.uid()))
  order by p.last_seen_at desc;
$$;
revoke all on function public.discover_at_airport() from public, anon;
grant execute on function public.discover_at_airport() to authenticated;

create or replace function public.tg_check_display_name()
returns trigger language plpgsql security definer set search_path = public as $$
declare problem text := public.display_name_problem(new.display_name);
begin
  -- Only for people saving their own profile: sign-up and the SQL Editor may
  -- leave a name blank.
  if auth.uid() is not null and public.is_blank(new.display_name) then
    raise exception 'Add your name.' using errcode = '22023';
  end if;
  if problem is not null and not exists (select 1 from public.admins where user_id = new.id) then
    raise exception '%', problem using errcode = '22023';
  end if;
  return new;
end $$;
