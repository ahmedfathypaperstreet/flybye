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
