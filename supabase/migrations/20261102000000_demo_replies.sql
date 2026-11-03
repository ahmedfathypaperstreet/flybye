-- ============================================================================
-- Demo profiles reply (TestFlight only)
-- ============================================================================
-- When someone messages a demo profile (seeded by flybye-app/scripts/
-- seed_demo_users.ts), the demo sends ONE canned in-persona reply per
-- conversation, 60–120s later. Remove before public launch together with the
-- demo users (`npm run seed -- --remove` cascades these rows away).
--
-- Flow: messages insert → tg_queue_demo_reply() queues a row with a due time →
-- pg_cron runs send_due_demo_replies() every 30s and posts the replies.
-- Both tables have RLS on with no policies: only the service role / definer
-- functions touch them.

create extension if not exists pg_cron;

-- One canned reply per demo user (filled by the seed script).
create table if not exists public.demo_personas (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  reply   text not null check (char_length(reply) between 1 and 4000)
);
alter table public.demo_personas enable row level security;

-- Pending replies. One row per conversation at most.
create table if not exists public.demo_reply_queue (
  conversation_id uuid primary key references public.conversations(id) on delete cascade,
  demo_id         uuid not null references public.profiles(id) on delete cascade,
  due_at          timestamptz not null
);
create index if not exists demo_reply_queue_due_idx on public.demo_reply_queue (due_at);
alter table public.demo_reply_queue enable row level security;

create or replace function public.tg_queue_demo_reply()
returns trigger language plpgsql security definer set search_path = public as $$
declare other uuid;
begin
  -- Messages sent BY a demo (including its own canned reply) never queue.
  if exists (select 1 from demo_personas where user_id = new.sender_id) then
    return new;
  end if;

  select case when c.user_a_id = new.sender_id then c.user_b_id else c.user_a_id end
    into other
    from conversations c
   where c.id = new.conversation_id;

  if other is null or not exists (select 1 from demo_personas where user_id = other) then
    return new;
  end if;

  -- One reply per conversation: skip if the demo already answered.
  if exists (select 1 from messages
              where conversation_id = new.conversation_id and sender_id = other) then
    return new;
  end if;

  insert into demo_reply_queue (conversation_id, demo_id, due_at)
  values (new.conversation_id, other, now() + make_interval(secs => 60 + floor(random() * 61)))
  on conflict (conversation_id) do nothing;
  return new;
end $$;

drop trigger if exists messages_queue_demo_reply on public.messages;
create trigger messages_queue_demo_reply after insert on public.messages
  for each row execute function public.tg_queue_demo_reply();

create or replace function public.send_due_demo_replies()
returns void language plpgsql security definer set search_path = public as $$
begin
  with due as (
    delete from demo_reply_queue
     where due_at <= now()
    returning conversation_id, demo_id
  )
  insert into messages (conversation_id, sender_id, body)
  select due.conversation_id, due.demo_id, p.reply
    from due
    join demo_personas p on p.user_id = due.demo_id
   -- respect blocks made while the reply was pending
   where not exists (
     select 1 from conversations c
       join blocks b on (b.blocker_id = c.user_a_id and b.blocked_id = c.user_b_id)
                     or (b.blocker_id = c.user_b_id and b.blocked_id = c.user_a_id)
      where c.id = due.conversation_id
   );
end $$;

revoke all on function public.send_due_demo_replies() from public, anon, authenticated;

-- Re-scheduling under the same name replaces the existing job.
select cron.schedule('demo-replies', '30 seconds', 'select public.send_due_demo_replies()');
