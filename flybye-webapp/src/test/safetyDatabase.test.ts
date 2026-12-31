// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { as, createDatabase, type Schema } from "./database";

const ANA = "00000000-0000-4000-8000-000000000001";
const BEN = "00000000-0000-4000-8000-000000000002";
const CAT = "00000000-0000-4000-8000-000000000003";

let db: PGlite;
const databases = new Map<Schema, PGlite>();
afterAll(async () => { for (const each of databases.values()) await each.close(); });

const open = async (schema: Schema) => {
  if (!databases.has(schema)) databases.set(schema, await createDatabase(schema));
  db = databases.get(schema)!;
  await db.exec("delete from auth.users");
};
const signUp = (id: string, displayName: string | null, email = `${id}@example.test`) =>
  db.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)",
    [id, email, displayName === null ? {} : { display_name: displayName }]);
const run = (uid: string | null, query: string, params: unknown[] = []) =>
  as(db, uid, async (tx) => (await tx.query<Record<string, unknown>>(query, params)).rows);

let chat: string;
/** Ana and Ben are talking and Ben shares his location; Cat is a stranger. All verified, at JFK. */
const setUp = async (schema: Schema) => {
  await open(schema);
  for (const [id, name] of [[ANA, "Ana"], [BEN, "Ben"], [CAT, "Cat"]]) await signUp(id, name);
  await db.exec("update public.profiles set verified = true, current_airport = 'JFK', avatar_url = 'a.jpg', role = 'PM', company = 'Acme'");
  chat = (await run(ANA, "select public.get_or_create_conversation($1) as id", [BEN]))[0].id as string;
  await send(ANA);
  await send(BEN);
  await run(BEN, "insert into public.location_shares (user_id, airport, terminal) values ($1, 'JFK', '4')", [BEN]);
};
const send = (uid: string) =>
  run(uid, "insert into public.messages (conversation_id, sender_id, body) values ($1, $2, 'hi') returning id", [chat, uid]);
const block = (from: string, to: string) =>
  run(from, "insert into public.blocks (blocker_id, blocked_id) values ($1, $2)", [from, to]);
const shareOf = (reader: string, owner: string) =>
  run(reader, "select airport, terminal from public.location_shares where user_id = $1", [owner]);

describe("before the migration (the holes this closes)", () => {
  beforeEach(() => setUp("beforeSafety"));

  it("a blocked person's messages still arrive", async () => {
    await block(ANA, BEN);
    expect(await send(BEN)).toHaveLength(1);
  });
  it("a stranger reads a live location", async () => {
    expect(await shareOf(CAT, BEN)).toHaveLength(1);
  });
});

describe.each(["migrations", "fresh"] as const)("blocks and location (%s)", (schema) => {
  beforeEach(() => setUp(schema));

  it("without a block, both people see the conversation and can write", async () => {
    for (const uid of [ANA, BEN]) {
      expect(await run(uid, "select id from public.conversations")).toHaveLength(1);
      expect(await run(uid, "select id from public.messages")).toHaveLength(2);
      expect(await send(uid)).toHaveLength(1);
      await db.query("delete from public.messages where id = (select id from public.messages order by created_at desc limit 1)");
    }
  });

  // Whoever blocks, the result is the same for both.
  describe.each([["Ana blocks Ben", ANA, BEN], ["Ben blocks Ana", BEN, ANA]])("%s", (_, blocker, blocked) => {
    beforeEach(() => block(blocker, blocked));

    it("neither can send", async () => {
      await expect(send(blocker)).rejects.toThrow(/row-level security/);
      await expect(send(blocked)).rejects.toThrow(/row-level security/);
    });

    it("the conversation, messages and profile are hidden from both, but kept", async () => {
      for (const [uid, other] of [[blocker, blocked], [blocked, blocker]]) {
        expect(await run(uid, "select id from public.conversations")).toEqual([]);
        expect(await run(uid, "select id from public.messages")).toEqual([]);
        expect(await run(uid, "select id from public.profiles where id = $1", [other])).toEqual([]);
        expect(await run(uid, "select id from public.discover_at_airport()")).toEqual([{ id: CAT }]);
      }
      expect((await db.query("select id from public.messages")).rows).toHaveLength(2);
    });

    it("neither can reopen it or read the other's location", async () => {
      for (const [uid, other] of [[blocker, blocked], [blocked, blocker]]) {
        await expect(run(uid, "select public.get_or_create_conversation($1)", [other])).rejects.toThrow(/not allowed/);
      }
      expect(await shareOf(ANA, BEN)).toEqual([]);
    });

    it("the blocked person can't read or remove the block", async () => {
      expect(await run(blocked, "select * from public.blocks")).toEqual([]);
      await run(blocked, "delete from public.blocks");
      await expect(send(blocked)).rejects.toThrow(/row-level security/);
    });

    it("removing the block brings everything back", async () => {
      await run(blocker, "delete from public.blocks where blocked_id = $1", [blocked]);
      expect(await run(blocked, "select id from public.messages")).toHaveLength(2);
      expect(await send(blocked)).toHaveLength(1);
    });
  });

  it("a block doesn't touch other conversations", async () => {
    await block(ANA, BEN);
    const [{ id }] = await run(ANA, "select public.get_or_create_conversation($1) as id", [CAT]);
    expect(await run(CAT, "select id from public.conversations")).toEqual([{ id }]);
    expect(await run(ANA,
      "insert into public.messages (conversation_id, sender_id, body) values ($1, $2, 'hi') returning id", [id, ANA])).toHaveLength(1);
  });

  it("the block check isn't in the schema the API exposes, or open to signed-out users", async () => {
    const { rows } = await db.query("select nspname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where proname = 'blocked_with'");
    expect(rows).toEqual([{ nspname: "private" }]);
    await expect(run(null, "select private.blocked_with($1)", [ANA])).rejects.toThrow(/permission denied/);
  });

  it("only someone you're talking to can read your active location", async () => {
    expect(await shareOf(ANA, BEN)).toEqual([{ airport: "JFK", terminal: "4" }]);
    expect(await shareOf(CAT, BEN)).toEqual([]);
    expect(await run(CAT, "select * from public.location_shares")).toEqual([]);
    await expect(run(null, "select * from public.location_shares")).resolves.toEqual([]);
  });

  it("switched off, only you can read it; the app can still save it", async () => {
    await run(BEN, "update public.location_shares set is_active = false where user_id = $1", [BEN]);
    expect(await shareOf(ANA, BEN)).toEqual([]);
    expect(await shareOf(BEN, BEN)).toHaveLength(1);
    expect(await run(BEN, `insert into public.location_shares (user_id, airport, is_active) values ($1, 'LHR', true)
      on conflict (user_id) do update set airport = excluded.airport, is_active = true returning airport`, [BEN]))
      .toEqual([{ airport: "LHR" }]);
    expect(await shareOf(ANA, BEN)).toHaveLength(1);
  });

  it("reports are saved and private to the reporter", async () => {
    await run(ANA, "insert into public.reports (reporter_id, reported_id, reason, details) values ($1, $2, 'Spam or scam', null)", [ANA, BEN]);
    expect(await run(ANA, "select reason, status from public.reports")).toEqual([{ reason: "Spam or scam", status: "open" }]);
    expect(await run(BEN, "select * from public.reports")).toEqual([]);
  });
});

const STAFF = [
  "FlyBye Support", "FlyBye", "Fly Bye", "fly-bye team", "F l y B y e", "FIyBye", "F1yBye", "TheFlyByeTeam", "Ana from FlyBye",
  "Admin", "ADMIN", "admin1", "Adm1n", "Àdmin", "Аdmin" /* Cyrillic A */, "ＡＤＭＩＮ", "𝐀𝐝𝐦𝐢𝐧", "ᴀᴅᴍɪɴ", "A d m i n", "ad\u200bmin",
  "Admin Team", "Site Admin", "Administrator", "AdminSupport", "Support", "Customer Support", "Moderator", "Staff", "Official",
  "The Security Team", "Trust & Safety",
];
const BADGE = [
  "✓ Verified", "✅", "✔️ Ana", "Ana ☑️", "Ana ✓", "Ana √", "Verified", "Ana (verified)", "VERIFIED Ana", "Ver1fied", "V e r i f i e d", "Vеrifiеd" /* Cyrillic e */,
];
const REAL = [
  "Ana", "Ryan O'Connor", "Badminton Bob", "Frank Staff", "Tomás Herrera", "Thế", "Trust Moyo", "Cliff Lybyer", "F. Lybyer",
  "Modou Diop", "Helper Smith", "José Supportes", "Vera Fields", "Oliver Field", "محمد علي", "أدمن حسن", "Админа Иванова", "Елена Петрова",
  "Νίκος Παπαδόπουλος", "田中 美咲", "Teamur Khan", "Ana 🌍", "Adminah Yusuf", "Bye Fly", "Jean-Luc 2",
];

describe.each(["migrations", "fresh"] as const)("display names (%s)", (schema) => {
  beforeAll(async () => {
    await open(schema);
    await signUp(ANA, "Ana");
  });
  const rename = (name: string) => run(ANA, "update public.profiles set display_name = $1 where id = $2", [name, ANA]);
  const nameOf = async (id: string) =>
    (await db.query<{ display_name: string }>("select display_name from public.profiles where id = $1", [id])).rows[0].display_name;

  it.each(STAFF)("rejects %j as staff", (name) => expect(rename(name)).rejects.toThrow(/staff account/));
  it.each(BADGE)("rejects %j as a fake badge", (name) => expect(rename(name)).rejects.toThrow(/check mark/));
  it.each(REAL)("accepts %j", async (name) => {
    await rename(name);
    expect(await nameOf(ANA)).toBe(name);
  });

  it("signing up with such a name, or an email like admin@, works and leaves the name blank", async () => {
    await signUp(BEN, "FlyBye Support");
    await signUp(CAT, null, "admin@company.test");
    expect([await nameOf(BEN), await nameOf(CAT)]).toEqual(["", ""]);
  });

  it("other sign-ups keep their name", async () => {
    await db.query("delete from auth.users where id <> $1", [ANA]);
    await signUp(BEN, "Ben Ali");
    await signUp(CAT, null, "cat.lee@company.test");
    expect([await nameOf(BEN), await nameOf(CAT)]).toEqual(["Ben Ali", "cat.lee"]);
  });

  it("the sign-up form can ask before there's an account", async () => {
    expect((await run(null, "select public.display_name_problem('Admin') as p"))[0].p).toMatch(/staff account/);
    expect((await run(null, "select public.display_name_problem('Ana') as p"))[0].p).toBeNull();
  });

  it("FlyBye's own admins may use a staff name", async () => {
    await db.query("insert into public.admins (user_id) values ($1)", [ANA]);
    await rename("FlyBye Support");
    expect(await nameOf(ANA)).toBe("FlyBye Support");
  });
});

it("the migrations blank fake names, stop abandoned shares, keep the rest, and can run twice", async () => {
  await open("beforeSafety");
  await signUp(ANA, "FlyBye Support");
  await signUp(BEN, "Ben ✅");
  await signUp(CAT, "Cat");
  await db.query(`insert into public.location_shares (user_id, airport, last_seen_at) values
    ($1, 'JFK', now() - interval '1 day'), ($2, 'JFK', now())`, [ANA, BEN]);
  for (const file of ["20261231000000_two_way_blocks.sql", "20261231010000_fake_names.sql"]) {
    const migration = readFileSync(path.resolve(__dirname, "../../../supabase/migrations", file), "utf8");
    await db.exec(migration);
    await db.exec(migration);
  }
  const { rows } = await db.query<{ display_name: string }>("select display_name from public.profiles order by id");
  expect(rows.map((r) => r.display_name)).toEqual(["", "", "Cat"]);
  expect((await db.query("select user_id from public.location_shares where is_active")).rows).toEqual([{ user_id: BEN }]);
});
