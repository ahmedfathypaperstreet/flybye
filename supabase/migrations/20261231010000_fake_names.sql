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
