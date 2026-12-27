// @vitest-environment node
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { as, createDatabase, type Schema } from "./database";

const ANA = "00000000-0000-4000-8000-000000000001";
const BEN = "00000000-0000-4000-8000-000000000002";
const CAT = "00000000-0000-4000-8000-000000000003";

let db: PGlite;
const databases = new Map<Schema, PGlite>();

const setUp = async (schema: Schema) => {
  if (!databases.has(schema)) databases.set(schema, await createDatabase(schema));
  db = databases.get(schema)!;
  await db.exec("delete from auth.users;");
  await db.exec(`insert into public.airports (iata_code, name, city, country) values
    ('JFK','JFK','New York','US'), ('LHR','Heathrow','London','GB'), ('DXB','Dubai','Dubai','AE')
    on conflict do nothing`);
  await db.query(
    `insert into auth.users (id, email, raw_user_meta_data) values
       ($1, 'ana@example.test', '{"display_name":"Ana"}'),
       ($2, 'ben@example.test', '{"display_name":"Ben"}'),
       ($3, 'cat@example.test', '{"display_name":"Cat"}')`,
    [ANA, BEN, CAT],
  );
  // Everyone is at JFK; only Ben is verified.
  await db.exec(`update public.profiles set current_airport = 'JFK', present_until = now() + interval '5 hours'`);
  await db.query("update public.profiles set verified = true where id = $1", [BEN]);
};

afterAll(async () => {
  for (const each of databases.values()) await each.close();
});

const run = (uid: string | null, query: string, params: unknown[] = []) =>
  as(db, uid, async (tx) => (await tx.query<Record<string, unknown>>(query, params)).rows);
const discover = (uid: string) => run(uid, "select * from public.discover_at_airport()");
const names = (rows: Record<string, unknown>[]) => rows.map((r) => r.display_name).sort();

const hours = (n: number) => new Date(Date.now() + n * 3600_000).toISOString();
const addFlight = (uid: string, changes: Record<string, unknown> = {}) => {
  const row = {
    user_id: uid, departure_airport: "JFK", arrival_airport: "LHR",
    departure_time: hours(0), arrival_time: hours(6), layover_airport: null, ...changes,
  };
  const cols = Object.keys(row);
  return run(uid, `insert into public.flights (${cols.join(", ")})
    values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning *`, Object.values(row));
};
const presence = async (uid: string) =>
  (await db.query<{ current_airport: string | null; present_until: Date | null }>(
    "select current_airport, present_until from public.profiles where id = $1", [uid])).rows[0];

describe("before the migration (the holes this closes)", () => {
  beforeEach(() => setUp("beforeDiscover"));

  it("Discover lists unverified users, with private fields", async () => {
    const rows = await discover(ANA);
    expect(names(rows)).toEqual(["Ben", "Cat"]);
    expect(rows[0]).toHaveProperty("present_until");
  });

  it("any user can read everyone's profiles and flights", async () => {
    await addFlight(BEN);
    expect(await run(ANA, "select * from public.profiles")).toHaveLength(3);
    expect(await run(ANA, "select * from public.flights")).toHaveLength(1);
  });

  it("a made-up airport is accepted", async () => {
    expect(await addFlight(ANA, { departure_airport: "ZZZ" })).toHaveLength(1);
  });
});

describe.each(["migrations", "fresh"] as const)("discover and flights (%s)", (schema) => {
  beforeEach(() => setUp(schema));

  describe("Discover", () => {
    it("lists verified users only, and an unverified user can still browse", async () => {
      expect(names(await discover(ANA))).toEqual(["Ben"]);
      expect(await discover(BEN)).toEqual([]);
    });

    it("returns only what a card shows", async () => {
      expect(Object.keys((await discover(ANA))[0]).sort()).toEqual([
        "avatar_url", "bio", "company", "current_airport", "display_name",
        "id", "industry", "intent", "role", "verified",
      ]);
    });

    it.each([
      ["banned", "is_banned = true"],
      ["at another airport", "current_airport = 'LHR'"],
      ["whose flight has landed", "present_until = now() - interval '1 minute'"],
    ])("leaves out someone %s", async (_, change) => {
      await db.query(`update public.profiles set ${change} where id = $1`, [BEN]);
      expect(await discover(ANA)).toEqual([]);
    });

    it("leaves out blocked people, in both directions", async () => {
      await db.query("update public.profiles set verified = true where id = $1", [ANA]);
      await run(ANA, "insert into public.blocks (blocker_id, blocked_id) values ($1, $2)", [ANA, BEN]);
      expect(await discover(ANA)).toEqual([]);
      expect(await discover(BEN)).toEqual([]);
    });

    it("can't be called signed out", async () => {
      await expect(run(null, "select * from public.discover_at_airport()")).rejects.toThrow(/permission denied/);
    });
  });

  describe("private rows", () => {
    it("profiles: your own, plus people you have a conversation with", async () => {
      expect(names(await run(ANA, "select * from public.profiles"))).toEqual(["Ana"]);
      await run(BEN, "select public.get_or_create_conversation($1)", [ANA]);
      expect(names(await run(ANA, "select * from public.profiles"))).toEqual(["Ana", "Ben"]);
      expect(names(await run(BEN, "select * from public.profiles"))).toEqual(["Ana", "Ben"]);
      expect(names(await run(CAT, "select * from public.profiles"))).toEqual(["Cat"]);
    });

    it("flights: your own only", async () => {
      await addFlight(BEN);
      expect(await run(BEN, "select * from public.flights")).toHaveLength(1);
      expect(await run(ANA, "select * from public.flights")).toEqual([]);
    });

    it("verified users can still message; unverified can't", async () => {
      const [{ id }] = await run(BEN, "select public.get_or_create_conversation($1) as id", [ANA]);
      const send = (uid: string) => run(uid,
        "insert into public.messages (conversation_id, sender_id, body) values ($1, $2, 'hi') returning id", [id, uid]);
      expect(await send(BEN)).toHaveLength(1);
      await expect(send(ANA)).rejects.toThrow(/row-level security/);
    });
  });

  describe("flight checks", () => {
    it("accepts a normal flight and tidies the codes", async () => {
      const [row] = await addFlight(ANA, { departure_airport: " jfk ", layover_airport: "dxb" });
      expect(row).toMatchObject({ departure_airport: "JFK", layover_airport: "DXB" });
    });

    it("accepts a flight that left yesterday and is still on its way", async () => {
      expect(await addFlight(ANA, { departure_time: hours(-10), arrival_time: hours(2) })).toHaveLength(1);
    });

    it.each([
      ["a made-up From", { departure_airport: "ZZZ" }, /"ZZZ" isn't an airport/],
      ["a made-up To", { arrival_airport: "banana" }, /"BANANA" isn't an airport/],
      ["a made-up layover", { layover_airport: "123" }, /"123" isn't an airport/],
      ["the same From and To", { arrival_airport: "JFK" }, /can't be the same/],
      ["arrival before departure", { departure_time: hours(6), arrival_time: hours(2) }, /after departure/],
      ["a flight that already landed", { departure_time: hours(-30), arrival_time: hours(-24) }, /already landed/],
    ])("rejects %s", async (_, changes, message) => {
      await expect(addFlight(ANA, changes)).rejects.toThrow(message);
    });

    it("checks edits too", async () => {
      const [{ id }] = await addFlight(ANA);
      await expect(run(ANA, "update public.flights set arrival_airport = 'ZZZ' where id = $1", [id]))
        .rejects.toThrow(/isn't an airport/);
    });
  });

  describe("deleting a flight", () => {
    const remove = (uid: string, id: unknown) => run(uid, "delete from public.flights where id = $1", [id]);

    it("removes you from Discover when it was your only one", async () => {
      const [{ id }] = await addFlight(BEN);
      await remove(BEN, id);
      expect(await presence(BEN)).toEqual({ current_airport: null, present_until: null });
      expect(await discover(ANA)).toEqual([]);
    });

    it("falls back to the flight you still have", async () => {
      await addFlight(BEN, { layover_airport: "DXB" });
      const [{ id }] = await addFlight(BEN);
      await remove(BEN, id);
      expect((await presence(BEN)).current_airport).toBe("DXB");
    });

    it("leaves the seed script's presence alone", async () => {
      await addFlight(BEN);
      await db.query("delete from public.flights where user_id = $1", [BEN]); // not a signed-in user
      expect((await presence(BEN)).current_airport).toBe("JFK");
    });

    it("doesn't get in the way of deleting an account", async () => {
      await addFlight(BEN);
      await db.query("delete from auth.users where id = $1", [BEN]);
      expect(await presence(BEN)).toBeUndefined();
    });
  });
});

it("the airport list covers flights well beyond the seed", async () => {
  await setUp("migrations");
  expect(await addFlight(ANA, { departure_airport: "CAI", arrival_airport: "SPX", layover_airport: "KEF" })).toHaveLength(1);
  const { rows } = await db.query<{ n: number }>("select count(*)::int as n from public.airports");
  expect(rows[0].n).toBe(4135);
});

it("the migration can be run twice", async () => {
  await setUp("migrations");
  const { readFileSync } = await import("node:fs");
  const path = await import("node:path");
  await db.exec(readFileSync(path.resolve(
    __dirname, "../../../supabase/migrations/20261227000000_discover_privacy_and_flight_checks.sql"), "utf8"));
  expect(names(await discover(ANA))).toEqual(["Ben"]);
});
