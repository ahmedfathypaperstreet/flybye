// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { as, createDatabase, type Schema } from "./database";

const ANA = "00000000-0000-4000-8000-000000000001";
const BEN = "00000000-0000-4000-8000-000000000002";
const CAT = "00000000-0000-4000-8000-000000000003";
const MIGRATION = readFileSync(
  path.resolve(__dirname, "../../../supabase/migrations/20261231040000_chat_unread.sql"), "utf8");

let db: PGlite;
const databases = new Map<Schema, PGlite>();
afterAll(async () => { for (const each of databases.values()) await each.close(); });

const run = (uid: string | null, query: string, params: unknown[] = []) =>
  as(db, uid, async (tx) => (await tx.query<Record<string, unknown>>(query, params)).rows);
const talk = async (from: string, to: string) =>
  (await run(from, "select public.get_or_create_conversation($1) as id", [to]))[0].id as string;
const send = (uid: string, chat: string, createdAt = "now()") =>
  run(uid, `insert into public.messages (conversation_id, sender_id, body, created_at) values ($1, $2, 'hi', ${createdAt})`, [chat, uid]);
const unread = async (uid: string) =>
  Object.fromEntries((await run(uid, "select * from public.unread_counts()")).map((r) => [r.conversation_id, Number(r.unread)]));
const order = async (uid: string) =>
  (await run(uid, "select id from public.conversations order by last_message_at desc nulls last")).map((r) => r.id);

let withBen: string;
let withCat: string;
const setUp = async (schema: Schema) => {
  if (!databases.has(schema)) databases.set(schema, await createDatabase(schema));
  db = databases.get(schema)!;
  await db.exec("delete from auth.users");
  for (const id of [ANA, BEN, CAT]) {
    await db.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{}')", [id, `${id}@example.test`]);
  }
  await db.exec("update public.profiles set verified = true");
  withBen = await talk(ANA, BEN);
  withCat = await talk(ANA, CAT);
};

describe("the migration on existing rows", () => {
  beforeEach(() => setUp("beforeChat"));

  it("last_message_at was missing; the migration fills it in and keeps it going", async () => {
    await send(ANA, withBen, "now() - interval '2 hours'");
    await send(CAT, withCat, "now() - interval '1 hour'");
    expect(await run(ANA, "select id from public.conversations where last_message_at is not null")).toEqual([]);
    await db.exec("begin");
    try {
      await db.exec(MIGRATION);
      const { rows } = await db.query("select id from public.conversations order by last_message_at desc");
      expect(rows).toEqual([{ id: withCat }, { id: withBen }]);
    } finally {
      await db.exec("rollback");
    }
  });

  it("only messages the recipient answered become read", async () => {
    await send(BEN, withBen, "now() - interval '3 hours'");
    await send(ANA, withBen, "now() - interval '2 hours'");
    await send(BEN, withBen, "now() - interval '1 hour'");
    await db.exec("begin");
    try {
      await db.exec(MIGRATION);
      const { rows } = await db.query<{ read: boolean }>("select read_at is not null as read from public.messages order by created_at");
      expect(rows.map((r) => r.read)).toEqual([true, true, false]);
    } finally {
      await db.exec("rollback");
    }
  });
});

describe.each(["migrations", "fresh"] as const)("chat (%s)", (schema) => {
  beforeEach(() => setUp(schema));

  it("the conversation with the latest message comes first, whoever sent it", async () => {
    await send(ANA, withBen);
    expect(await order(ANA)).toEqual([withBen, withCat]);
    await send(CAT, withCat);
    expect(await order(ANA)).toEqual([withCat, withBen]);
    await send(ANA, withBen);
    expect(await order(ANA)).toEqual([withBen, withCat]);
  });

  it("a made-up time can't pin a conversation to the top or move it back", async () => {
    await send(BEN, withBen, "now() + interval '10 years'");
    await send(CAT, withCat);
    expect(await order(ANA)).toEqual([withCat, withBen]);
    await send(CAT, withCat, "now() - interval '10 years'");
    expect(await order(ANA)).toEqual([withCat, withBen]);
  });

  it("people still can't change conversations or messages themselves", async () => {
    await send(BEN, withBen);
    expect(await run(ANA, "update public.conversations set last_message_at = null returning id")).toEqual([]);
    expect(await run(ANA, "update public.messages set body = 'x' returning id")).toEqual([]);
  });

  it("counts what others sent, per conversation, and opening one clears only that one", async () => {
    await send(BEN, withBen);
    await send(BEN, withBen);
    await send(CAT, withCat);
    await send(ANA, withCat);
    expect(await unread(ANA)).toEqual({ [withBen]: 2, [withCat]: 1 });
    expect(await unread(BEN)).toEqual({});
    expect(await unread(CAT)).toEqual({ [withCat]: 1 });

    await run(ANA, "select public.mark_conversation_read($1)", [withBen]);
    expect(await unread(ANA)).toEqual({ [withCat]: 1 });
    // Ben can see that his messages were read.
    expect(await run(BEN, "select read_at is not null as read from public.messages")).toEqual([{ read: true }, { read: true }]);
  });

  it("nobody else can mark messages read or count them", async () => {
    await send(BEN, withBen);
    await run(CAT, "select public.mark_conversation_read($1)", [withBen]);
    await run(BEN, "select public.mark_conversation_read($1)", [withBen]);
    expect(await unread(ANA)).toEqual({ [withBen]: 1 });
    expect(await unread(CAT)).toEqual({});
    await expect(unread(null as never)).rejects.toThrow(/permission denied/);
  });

  it.each([["Ana blocks Ben", ANA, BEN], ["Ben blocks Ana", BEN, ANA]])("%s: his messages no longer count", async (_, from, to) => {
    await send(BEN, withBen);
    await run(from, "insert into public.blocks (blocker_id, blocked_id) values ($1, $2)", [from, to]);
    expect(await unread(ANA)).toEqual({});
    await run(from, "delete from public.blocks");
    expect(await unread(ANA)).toEqual({ [withBen]: 1 });
  });

  it("sending the same message twice is refused as a duplicate, or by the block", async () => {
    const again = () => run(ANA, "insert into public.messages (id, conversation_id, sender_id, body) values ($1, $2, $3, 'hi')", [CAT, withBen, ANA]);
    await again();
    await expect(again()).rejects.toMatchObject({ code: "23505" });
    await run(BEN, "insert into public.blocks (blocker_id, blocked_id) values ($1, $2)", [BEN, ANA]);
    await expect(again()).rejects.toMatchObject({ code: "42501" });
  });
});
