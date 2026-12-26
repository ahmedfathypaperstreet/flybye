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
