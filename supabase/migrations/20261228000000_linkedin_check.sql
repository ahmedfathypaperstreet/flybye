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
