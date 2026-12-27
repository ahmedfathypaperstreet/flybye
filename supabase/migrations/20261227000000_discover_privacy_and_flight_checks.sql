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
