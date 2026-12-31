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
