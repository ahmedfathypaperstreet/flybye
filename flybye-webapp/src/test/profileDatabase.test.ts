// @vitest-environment node
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { isBlank } from "@/lib/profile";
import { as, createDatabase, type Schema } from "./database";

const ANA = "00000000-0000-4000-8000-000000000001";
const BEN = "00000000-0000-4000-8000-000000000002";

let db: PGlite;
const databases = new Map<Schema, PGlite>();
const setUp = async (schema: Schema) => {
  if (!databases.has(schema)) databases.set(schema, await createDatabase(schema));
  db = databases.get(schema)!;
  await db.exec("delete from auth.users;");
  await signUp(ANA, "Ana");
  await signUp(BEN, "Ben");
  await db.exec(`update public.profiles set verified = true, current_airport = 'JFK',
    avatar_url = 'a.jpg', role = 'PM', company = 'Acme'`);
};
afterAll(async () => { for (const each of databases.values()) await each.close(); });

const signUp = (id: string, name: string) =>
  db.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)",
    [id, `${id}@example.test`, { display_name: name }]);
const run = (uid: string | null, query: string, params: unknown[] = []) =>
  as(db, uid, async (tx) => (await tx.query<Record<string, unknown>>(query, params)).rows);
const listed = async () => (await run(ANA, "select id from public.discover_at_airport()")).map((r) => r.id);
const nameOf = async (id: string) =>
  (await db.query<{ display_name: string }>("select display_name from public.profiles where id = $1", [id])).rows[0].display_name;

const BLANKS = [null, "", "   ", "\t\n", "\u00a0", "\u200b\u200b", "\u3164", "\u2800 \ufeff"];
const NOT_BLANK = ["a", " Ana ", "محمد", "李", "\u200bAna", "👋", "-"];

describe("before the migration (the holes this closes)", () => {
  beforeEach(() => setUp("beforeProfiles"));

  it("Discover lists a blank profile, and a name of spaces is saved", async () => {
    await run(BEN, "update public.profiles set role = null, company = null, avatar_url = null, display_name = '  ' where id = $1", [BEN]);
    expect(await listed()).toEqual([BEN]);
  });
});

describe.each(["migrations", "fresh"] as const)("complete profiles (%s)", (schema) => {
  beforeEach(() => setUp(schema));

  it("lists a complete profile", async () => expect(await listed()).toEqual([BEN]));

  it.each(["avatar_url", "role", "company"])("hides someone without %s until they add it", async (column) => {
    for (const blank of BLANKS) {
      await run(BEN, `update public.profiles set ${column} = $2 where id = $1`, [BEN, blank]);
      expect(await listed(), JSON.stringify(blank)).toEqual([]);
    }
    await run(BEN, `update public.profiles set ${column} = 'x' where id = $1`, [BEN]);
    expect(await listed()).toEqual([BEN]);
  });

  it("someone with a blank profile can still browse", async () => {
    await run(ANA, "update public.profiles set role = null, company = null, avatar_url = null where id = $1", [ANA]);
    expect(await listed()).toEqual([BEN]);
  });

  it("refuses a blank name, and keeps the old one", async () => {
    for (const blank of BLANKS.filter((b) => b !== null)) {
      await expect(run(BEN, "update public.profiles set display_name = $2 where id = $1", [BEN, blank]),
        JSON.stringify(blank)).rejects.toThrow("Add your name.");
    }
    expect(await nameOf(BEN)).toBe("Ben");
  });

  it("a sign-up with a blank name works, but isn't listed", async () => {
    await db.query("delete from auth.users where id = $1", [BEN]);
    await signUp(BEN, "  ");
    await db.exec("update public.profiles set verified = true, current_airport = 'JFK', avatar_url = 'a.jpg', role = 'PM', company = 'Acme'");
    expect(await listed()).toEqual([]);
    // What the phone app's first screen sends: everything but the name.
    await run(BEN, "update public.profiles set role = 'CTO', bio = null where id = $1", [BEN]);
    await run(BEN, "update public.profiles set display_name = 'Ben' where id = $1", [BEN]);
    expect(await listed()).toEqual([BEN]);
  });

  it("the web app and the database agree on what's blank", async () => {
    for (const text of [...BLANKS, ...NOT_BLANK]) {
      const { rows } = await db.query<{ b: boolean }>("select public.is_blank($1) as b", [text]);
      expect([text, rows[0].b]).toEqual([text, isBlank(text)]);
    }
    expect(BLANKS.every(isBlank)).toBe(true);
    expect(NOT_BLANK.some(isBlank)).toBe(false);
  });
});
