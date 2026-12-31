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
