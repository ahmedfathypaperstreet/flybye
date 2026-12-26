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
