// @vitest-environment node
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { as, createDatabase, type Schema } from "./database";

const ANA = "00000000-0000-4000-8000-000000000001";
const BEN = "00000000-0000-4000-8000-000000000002";

let db: PGlite;
const databases = new Map<Schema, PGlite>();
const setUp = async (schema: Schema) => {
  if (!databases.has(schema)) databases.set(schema, await createDatabase(schema));
  db = databases.get(schema)!;
  await db.exec("delete from auth.users;");
  await db.query(
    `insert into auth.users (id, email, raw_user_meta_data) values
       ($1, 'ana@example.test', '{"display_name":"Ana"}'), ($2, 'ben@example.test', '{"display_name":"Ben"}')`,
    [ANA, BEN],
  );
  await db.exec("update public.profiles set verified = true, avatar_url = 'a.jpg', role = 'PM', company = 'Acme'");
};
afterAll(async () => {
  for (const each of databases.values()) await each.close();
});

type Row = Record<string, unknown>;
const run = (uid: string | null, query: string, params: unknown[] = []) =>
  as(db, uid, async (tx) => (await tx.query<Row>(query, params)).rows);
const at = (hours: number) => new Date(Date.now() + hours * 3600_000);
const addFlight = (uid: string, changes: Row = {}) => {
  const row: Row = {
    user_id: uid, departure_airport: "JFK", arrival_airport: "LHR",
    departure_time: at(2), arrival_time: at(8), ...changes,
  };
  const cols = Object.keys(row);
  return run(uid, `insert into public.flights (${cols.join(", ")})
    values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning *`, Object.values(row));
};
const flights = (uid: string) => run(uid, "select * from public.flights");
const presence = async (uid: string) =>
  (await db.query<{ current_airport: string | null; present_until: Date | null }>(
    "select current_airport, present_until from public.profiles where id = $1", [uid])).rows[0];
/** What installed phone builds send right after saving a flight. */
const sendMobilePresence = (uid: string, airport: string, until: Date) =>
  run(uid, "update public.profiles set current_airport = $2, present_until = $3 where id = $1", [uid, airport, until]);

describe("before the migration (the holes this closes)", () => {
  beforeEach(() => setUp("beforeFlights"));

  it("two flights are kept, and presence lasts until arrival", async () => {
    await addFlight(ANA);
    await addFlight(ANA, { departure_airport: "LHR", arrival_airport: "JFK" });
    expect(await flights(ANA)).toHaveLength(2);
    await sendMobilePresence(ANA, "JFK", at(8));
    expect((await presence(ANA)).present_until!.getTime()).toBeGreaterThan(at(7).getTime());
  });

  it("bad details are accepted", async () => {
    expect(await addFlight(ANA, {
      flight_number: "BANANA", layover_airport: "JFK", layover_duration_minutes: -30,
      departure_time: at(24 * 500), arrival_time: at(24 * 500 + 1 / 60),
    })).toHaveLength(1);
    expect(await run(ANA, "update public.profiles set home_airport = 'ZZZ' where id = $1 returning id", [ANA])).toHaveLength(1);
  });
});

describe.each(["migrations", "fresh"] as const)("flight rules (%s)", (schema) => {
  beforeEach(() => setUp(schema));

  describe("one flight per person", () => {
    it("a new flight replaces the old one, and only your own", async () => {
      await addFlight(ANA);
      await addFlight(BEN);
      await addFlight(ANA, { departure_airport: "LHR", arrival_airport: "DXB" });
      expect(await flights(ANA)).toMatchObject([{ departure_airport: "LHR", arrival_airport: "DXB" }]);
      expect((await presence(ANA)).current_airport).toBe("LHR");
      expect(await flights(BEN)).toHaveLength(1);
    });

    it("a refused flight leaves the old one in place", async () => {
      await addFlight(ANA);
      await expect(addFlight(ANA, { departure_airport: "ZZZ" })).rejects.toThrow(/isn't an airport/);
      expect(await flights(ANA)).toMatchObject([{ departure_airport: "JFK" }]);
      expect((await presence(ANA)).current_airport).toBe("JFK");
    });

    it("several in one insert leave exactly one", async () => {
      await run(ANA, `insert into public.flights (user_id, departure_airport, arrival_airport, departure_time, arrival_time)
        values ($1, 'JFK', 'LHR', $2, $3), ($1, 'LHR', 'DXB', $2, $3)`, [ANA, at(1), at(7)]);
      expect(await flights(ANA)).toHaveLength(1);
      expect((await presence(ANA)).current_airport).toBe((await flights(ANA))[0].departure_airport);
    });

    it("the steps an installed phone build takes still work", async () => {
      await addFlight(ANA);
      const [{ id }] = await addFlight(ANA, { departure_airport: "LAX" });
      await run(ANA, "delete from public.flights where user_id = $1 and id <> $2", [ANA, id]);
      await sendMobilePresence(ANA, "LAX", at(8));
      expect(await flights(ANA)).toMatchObject([{ id }]);
      expect(await presence(ANA)).toMatchObject({ current_airport: "LAX" });
    });
  });

  describe("presence", () => {
    it("without a layover it ends at departure, whatever the phone sends", async () => {
      const [flight] = await addFlight(ANA);
      expect(await presence(ANA)).toEqual({ current_airport: "JFK", present_until: flight.departure_time });
      await sendMobilePresence(ANA, "JFK", at(8));
      expect(await presence(ANA)).toEqual({ current_airport: "JFK", present_until: flight.departure_time });
    });

    it("someone who has departed isn't listed; someone who hasn't is", async () => {
      await addFlight(BEN);
      await addFlight(ANA);
      expect(await run(ANA, "select id from public.discover_at_airport()")).toEqual([{ id: BEN }]);
      await addFlight(BEN, { departure_time: at(-1), arrival_time: at(5) });
      expect(await run(ANA, "select id from public.discover_at_airport()")).toEqual([]);
    });

    it("with a layover it's the layover airport until arrival", async () => {
      const [flight] = await addFlight(ANA, { layover_airport: "DXB", layover_duration_minutes: 90, departure_time: at(-1) });
      expect(await presence(ANA)).toEqual({ current_airport: "DXB", present_until: flight.arrival_time });
    });

    it("follows edits, and is cleared when the flight is deleted", async () => {
      await addFlight(ANA);
      const [flight] = await run(ANA, `update public.flights set departure_airport = 'LAX', departure_time = $1 returning *`, [at(3)]);
      expect(await presence(ANA)).toEqual({ current_airport: "LAX", present_until: flight.departure_time });
      await run(ANA, "delete from public.flights");
      expect(await presence(ANA)).toEqual({ current_airport: null, present_until: null });
    });

    it("can't be claimed without a flight", async () => {
      await sendMobilePresence(ANA, "JFK", at(100));
      expect(await presence(ANA)).toEqual({ current_airport: null, present_until: null });
    });

    it("the demo seed script (not a signed-in user) still sets its own", async () => {
      const until = at(24 * 14);
      await db.query("update public.profiles set current_airport = 'JFK', present_until = $2 where id = $1", [BEN, until]);
      await db.query("delete from public.flights where user_id = $1", [BEN]);
      await db.query(`insert into public.flights (user_id, departure_airport, arrival_airport, departure_time, arrival_time)
        values ($1, 'JFK', 'LHR', $2, $3)`, [BEN, at(2), at(7)]);
      expect(await presence(BEN)).toEqual({ current_airport: "JFK", present_until: until });
    });

    it("saving other profile fields doesn't touch it", async () => {
      await db.query("update public.profiles set current_airport = 'JFK', present_until = $2 where id = $1", [BEN, at(99)]);
      await run(BEN, "update public.profiles set bio = 'hi' where id = $1", [BEN]);
      expect((await presence(BEN)).current_airport).toBe("JFK");
    });
  });

  describe("checks", () => {
    it.each([
      ["AA 1234", "AA1234"], ["ba-178", "BA178"], ["U2 8001", "U28001"], ["9W12", "9W12"],
      ["BAW178", "BAW178"], ["LH400A", "LH400A"], ["  ", null], [null, null],
    ])("flight number %s is saved as %s", async (typed, saved) => {
      expect((await addFlight(ANA, { flight_number: typed }))[0].flight_number).toBe(saved);
    });

    it.each(["banana", "1234", "AA", "AA12345", "A1B2C3", "AAAA12", "✈12"])("flight number %s is refused", async (typed) => {
      await expect(addFlight(ANA, { flight_number: typed })).rejects.toThrow(/flight number/);
    });

    it.each([15, 180, 1440, null])("a layover of %s minutes is fine", async (minutes) => {
      expect(await addFlight(ANA, { layover_airport: "DXB", layover_duration_minutes: minutes, arrival_time: at(30) })).toHaveLength(1);
    });

    it.each([0, -30, 14, 1441, 10000])("a layover of %s minutes is refused", async (minutes) => {
      await expect(addFlight(ANA, { layover_airport: "DXB", layover_duration_minutes: minutes }))
        .rejects.toThrow(/between 15 minutes and 24 hours/);
    });

    it("minutes without a layover airport are dropped", async () => {
      expect((await addFlight(ANA, { layover_duration_minutes: 0 }))[0].layover_duration_minutes).toBeNull();
    });

    it.each([
      ["a layover at From", { layover_airport: "jfk" }, /different airport/],
      ["a layover at To", { layover_airport: "LHR" }, /different airport/],
      ["a 1-minute flight", { arrival_time: at(2 + 1 / 60) }, /at least 15 minutes/],
      ["a flight over a year ahead", { departure_time: at(24 * 367), arrival_time: at(24 * 367 + 6) }, /up to a year ahead/],
    ])("refuses %s", async (_, changes, message) => {
      await expect(addFlight(ANA, changes)).rejects.toThrow(message);
    });

    it("accepts 15 minutes, and 11 months ahead", async () => {
      const departs = at(24 * 335);
      expect(await addFlight(ANA, {
        departure_time: departs, arrival_time: new Date(departs.getTime() + 15 * 60_000),
      })).toHaveLength(1);
    });

    it("checks edits of the new fields too", async () => {
      await addFlight(ANA);
      await expect(run(ANA, "update public.flights set flight_number = 'banana'")).rejects.toThrow(/flight number/);
    });
  });

  describe("home airport", () => {
    const setHome = (code: string | null) =>
      run(ANA, "update public.profiles set home_airport = $2 where id = $1 returning home_airport", [ANA, code]);

    it("is tidied, and can be empty", async () => {
      expect(await setHome(" jfk ")).toEqual([{ home_airport: "JFK" }]);
      expect(await setHome("")).toEqual([{ home_airport: null }]);
    });

    it.each(["ZZZ", "123", "مطار"])("%s is refused", async (code) => {
      await expect(setHome(code)).rejects.toThrow(/Home airport: ".*" isn't an airport/);
    });

    it("an old unknown one doesn't block other edits", async () => {
      await db.exec("alter table public.profiles disable trigger profiles_check_home_airport");
      await setHome("5");
      await db.exec("alter table public.profiles enable trigger profiles_check_home_airport");
      expect(await run(ANA, "update public.profiles set home_airport = '5', bio = 'hi' where id = $1 returning bio", [ANA]))
        .toEqual([{ bio: "hi" }]);
    });
  });

  it("airport search is open to signed-in and signed-out users", async () => {
    const [first] = await run(ANA, "select * from public.search_airports('jfk')");
    expect(first).toMatchObject({ iata_code: "JFK", city: "New York", timezone: "America/New_York" });
    expect(await run(null, "select * from public.search_airports('')")).toEqual([]);
  });
});

describe("the full airport list", () => {
  beforeEach(() => setUp("migrations"));
  const codes = async (q: string) => (await run(ANA, "select iata_code from public.search_airports($1)", [q])).map((r) => r.iata_code);

  it("every airport has a time zone the database and the browser know", async () => {
    const { rows } = await db.query<{ timezone: string; known: boolean }>(`select distinct timezone,
      exists (select 1 from pg_timezone_names n where n.name = a.timezone) as known from public.airports a`);
    expect(rows.filter((r) => !r.known)).toEqual([]);
    for (const { timezone } of rows) expect(() => new Intl.DateTimeFormat("en-US", { timeZone: timezone })).not.toThrow();
  });

  it.each([
    ["CAI", "Africa/Cairo"], ["NBO", "Africa/Nairobi"], ["BKK", "Asia/Bangkok"], ["KEF", "Atlantic/Reykjavik"],
    ["URC", "Asia/Shanghai"], ["ADL", "Australia/Adelaide"], ["KTM", "Asia/Kathmandu"], ["HNL", "Pacific/Honolulu"],
  ])("%s is in %s", async (code, zone) => {
    const { rows } = await db.query<Row>("select timezone from public.airports where iata_code = $1", [code]);
    expect(rows).toEqual([{ timezone: zone }]);
  });

  it("search finds codes, cities and names, without accents, and treats symbols as text", async () => {
    expect((await codes("lhr"))[0]).toBe("LHR");
    expect(await codes("london")).toEqual(expect.arrayContaining(["LHR", "LGW"]));
    expect((await codes("new york"))[0]).toBe("JFK");
    expect(await codes("heathrow")).toEqual(["LHR"]);
    expect(await codes("araxa")).toEqual(["AAX"]);
    expect(await codes("Araxá")).toEqual(["AAX"]);
    expect(await codes("%")).toEqual([]);
    expect(await codes("a")).toHaveLength(8);
  });

  it("both migrations can be run twice", async () => {
    const { readFileSync } = await import("node:fs");
    const path = await import("node:path");
    for (const file of ["20261231020000_airport_time_zones.sql", "20261231030000_flight_rules.sql"]) {
      await db.exec(readFileSync(path.resolve(__dirname, "../../../supabase/migrations", file), "utf8"));
    }
    await addFlight(ANA);
    await addFlight(ANA);
    expect(await flights(ANA)).toHaveLength(1);
  });
});
