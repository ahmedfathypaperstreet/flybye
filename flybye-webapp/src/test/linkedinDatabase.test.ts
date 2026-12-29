// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LINKEDIN_ERROR, parseLinkedinUrl } from "@/lib/linkedin";
import { as, createDatabase } from "./database";

const ANA = "00000000-0000-4000-8000-000000000001";
const BEN = "00000000-0000-4000-8000-000000000002";
const CAT = "00000000-0000-4000-8000-000000000003";

const VALID: [string, string | null][] = [
  ["https://linkedin.com/in/ana", "https://linkedin.com/in/ana"],
  ["https://www.linkedin.com/in/ana-b-123/?utm_source=share", "https://www.linkedin.com/in/ana-b-123/?utm_source=share"],
  ["  linkedin.com/in/ana ", "https://linkedin.com/in/ana"],
  ["HTTP://uk.LinkedIn.com/in/ana", "https://uk.LinkedIn.com/in/ana"],
  ["https://linkedin.com/in/josé", "https://linkedin.com/in/josé"],
  ["", null],
  ["   ", null],
];
const INVALID = [
  "banana",
  "javascript:alert(1)",
  "javascript:alert(1)//linkedin.com/in/ana",
  "data:text/html,linkedin.com/in/ana",
  "https://evil.com/linkedin.com/in/ana",
  "https://linkedin.com.evil.com/in/ana",
  "https://evillinkedin.com/in/ana",
  "https://evil.com@linkedin.com/in/ana",
  "https://linkedin.com/in/",
  "https://linkedin.com/",
  "https://linkedin.com/in/ana javascript:alert(1)",
  "https://linkedin.com/in/ana\njavascript:alert(1)",
];

describe("web check", () => {
  it.each(VALID)("accepts %j", (input, saved) => expect(parseLinkedinUrl(input)).toBe(saved));
  it.each(INVALID)("rejects %j", (input) => expect(parseLinkedinUrl(input)).toBeUndefined());
});

const addUsers = (db: PGlite) =>
  db.query("insert into auth.users (id, email) values ($1, 'a@example.test'), ($2, 'b@example.test'), ($3, 'c@example.test')",
    [ANA, BEN, CAT]);
const saved = async (db: PGlite, uid: string) =>
  (await db.query<{ linkedin_url: string | null }>("select linkedin_url from public.profiles where id = $1", [uid]))
    .rows[0].linkedin_url;

describe.each(["migrations", "fresh"] as const)("database check (%s)", (schema) => {
  let db: PGlite;
  beforeAll(async () => {
    db = await createDatabase(schema);
    await addUsers(db);
  });
  afterAll(() => db.close());
  const save = (url: string) =>
    as(db, ANA, (tx) => tx.query("update public.profiles set linkedin_url = $1 where id = $2", [url, ANA]));

  it.each(VALID)("accepts %j", async (input, expected) => {
    await save(input);
    expect(await saved(db, ANA)).toBe(expected);
  });
  it.each(INVALID)("rejects %j", async (input) => {
    await expect(save(input)).rejects.toThrow(LINKEDIN_ERROR);
  });
});

it("the migration clears bad links, keeps good ones, and can run twice", async () => {
  const db = await createDatabase("beforeDiscover");
  await addUsers(db);
  const set = (uid: string, url: string) =>
    db.query("update public.profiles set linkedin_url = $1 where id = $2", [url, uid]);
  await set(ANA, "javascript:alert(1)");
  await set(BEN, "www.linkedin.com/in/ben");
  await set(CAT, "banana");
  const migration = readFileSync(
    path.resolve(__dirname, "../../../supabase/migrations/20261228000000_linkedin_check.sql"), "utf8");
  await db.exec(migration);
  await db.exec(migration);
  expect(await saved(db, ANA)).toBeNull();
  expect(await saved(db, BEN)).toBe("https://www.linkedin.com/in/ben");
  expect(await saved(db, CAT)).toBeNull();
  await db.close();
});
