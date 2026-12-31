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
