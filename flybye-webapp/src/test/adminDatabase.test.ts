// @vitest-environment node
import type { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { as, createDatabase, type Schema } from "./database";

const ADMIN = "00000000-0000-4000-8000-00000000000a";
const ANA = "00000000-0000-4000-8000-000000000001";
const BEN = "00000000-0000-4000-8000-000000000002";
const DENIED = /permission denied|row-level security/;

let db: PGlite;

// One database per schema (they're slow to create), emptied before each test.
const databases = new Map<Schema, PGlite>();
const setUp = async (schema: Schema) => {
  if (!databases.has(schema)) databases.set(schema, await createDatabase(schema));
  db = databases.get(schema)!;
  await db.exec("delete from auth.users; delete from storage.objects;"); // cascades to every table used here
  await db.query(
    `insert into auth.users (id, email, raw_user_meta_data) values
       ($1, 'owner@example.test', '{"display_name":"Owner"}'),
       ($2, 'ana@example.test', '{"display_name":"Ana Test"}'),
       ($3, 'ben@example.test', '{"display_name":"Ben Test"}')`,
    [ADMIN, ANA, BEN],
  );
};

afterAll(async () => {
  for (const each of databases.values()) await each.close();
});

const run = (uid: string | null, query: string, params: unknown[] = []) =>
  as(db, uid, async (tx) => (await tx.query<Record<string, unknown>>(query, params)).rows);

// The exact upsert both apps send (IDUploadCard.tsx, verification_repo.dart),
// in the form PostgREST turns it into.
const submit = (uid: string, document = `${uid}/id-1.jpg`, changes: Record<string, unknown> = {}) => {
  const row = {
    user_id: uid, document_url: document, status: "pending",
    reviewed_at: null, reviewed_by: null, rejection_reason: null, ...changes,
  };
  const cols = Object.keys(row);
  return run(
    uid,
    `insert into public.verification_requests (${cols.join(", ")})
     values (${cols.map((_, i) => `$${i + 1}`).join(", ")})
     on conflict (user_id) do update set ${cols.map((c) => `${c} = excluded.${c}`).join(", ")}
     returning id`,
    Object.values(row),
  );
};

const request = async (uid: string) =>
  (await db.query<Record<string, unknown>>(
    "select * from public.verification_requests where user_id = $1", [uid])).rows[0];
const profile = async (uid: string) =>
  (await db.query<Record<string, unknown>>("select * from public.profiles where id = $1", [uid])).rows[0];

const list = (uid: string | null, status: string | null = null, search: string | null = null) =>
  run(uid, "select * from public.admin_list_verifications($1, $2)", [status, search]);

const review = async (
  uid: string | null, target: string, decision: string,
  { reason = null as string | null, document = undefined as string | undefined, current = undefined as string | undefined } = {},
) => {
  const r = await request(target);
  return run(uid, "select public.admin_review_verification($1, $2, $3, $4, $5)", [
    r.id, decision, document ?? r.document_url, current ?? r.status, reason,
  ]);
};

describe("before the migration (the hole this closes)", () => {
  beforeEach(() => setUp("before"));

  it("a user can verify themselves through their profile", async () => {
    await run(ANA, "update public.profiles set verified = true, is_banned = false where id = $1", [ANA]);
    expect((await profile(ANA)).verified).toBe(true);
  });

  it("a user can approve their own request", async () => {
    await submit(ANA);
    await run(ANA, "update public.verification_requests set status = 'approved' where user_id = $1", [ANA]);
    expect((await profile(ANA)).verified).toBe(true);
  });
});

// apply_fresh.sql is a hand-kept mirror, so it has to pass the same tests.
describe.each(["migrations", "fresh"] as const)("admin verification (%s)", (schema) => {
  beforeEach(async () => {
    await setUp(schema);
    await db.query(
      "insert into public.admins (user_id) select id from auth.users where lower(email) = lower('Owner@example.test')");
  });

  describe("users can't verify themselves", () => {
    it.each(["verified = true", "verification_status = 'approved'", "is_banned = false"])(
      "profiles: %s", async (change) => {
        await expect(run(ANA, `update public.profiles set ${change} where id = $1`, [ANA])).rejects.toThrow(DENIED);
      });

    it("profiles: not through an insert either", async () => {
      await db.query("delete from public.profiles where id = $1", [ANA]);
      await expect(run(ANA, "insert into public.profiles (id, verified) values ($1, true)", [ANA])).rejects.toThrow(DENIED);
    });

    it.each([
      ["approved", { status: "approved" }],
      ["rejected", { status: "rejected" }],
      ["a fake review date", { reviewed_at: "2026-01-01" }],
      ["a fake reviewer", { reviewed_by: ADMIN }],
      ["a fake reason", { rejection_reason: "x" }],
      ["a forged submitted date", { created_at: "2020-01-01" }],
    ])("requests: can't submit or resubmit with %s", async (_name, changes) => {
      await expect(submit(ANA, undefined, changes)).rejects.toThrow(DENIED);
      await submit(ANA);
      await expect(submit(ANA, undefined, changes)).rejects.toThrow(DENIED);
      expect((await profile(ANA)).verified).toBe(false);
    });

    it("requests: a plain status update is refused", async () => {
      await submit(ANA);
      await expect(
        run(ANA, "update public.verification_requests set status = 'approved' where user_id = $1", [ANA]),
      ).rejects.toThrow(DENIED);
    });

    it("requests: can't point at someone else's ID photo, or submit for someone else", async () => {
      await expect(submit(ANA, `${BEN}/id-1.jpg`)).rejects.toThrow(DENIED);
      await expect(submit(ANA, undefined, { user_id: BEN })).rejects.toThrow(DENIED);
    });

    it("requests: can't be deleted by the user", async () => {
      await submit(ANA);
      await expect(run(ANA, "delete from public.verification_requests where user_id = $1", [ANA])).rejects.toThrow(DENIED);
    });

    it("the admin list can't be read or changed", async () => {
      await expect(run(ANA, "insert into public.admins (user_id) values ($1)", [ANA])).rejects.toThrow(DENIED);
      await expect(run(ANA, "select * from public.admins")).rejects.toThrow(DENIED);
      await expect(run(ADMIN, "insert into public.admins (user_id) values ($1)", [ANA])).rejects.toThrow(DENIED);
    });
  });

  describe("what users do today still works", () => {
    it("editing every profile field either app writes", async () => {
      await run(ANA, `update public.profiles set display_name = 'Ana', role = 'PM', company = 'Acme',
        industry = 'Tech', intent = 'hiring', linkedin_url = 'https://linkedin.com/in/ana', bio = 'hi', avatar_url = 'a',
        home_airport = 'JFK', current_airport = 'LHR', present_until = now() where id = $1`, [ANA]);
      await run(ANA, "select public.touch_last_seen()");
      expect(await profile(ANA)).toMatchObject({ display_name: "Ana", current_airport: "LHR", home_airport: "JFK" });
    });

    it("not editing someone else's profile", async () => {
      await run(ANA, "update public.profiles set bio = 'hacked' where id = $1", [BEN]);
      expect((await profile(BEN)).bio).toBeNull();
    });

    it("submitting, then resubmitting after a rejection", async () => {
      await submit(ANA);
      await db.exec("update public.verification_requests set created_at = '2020-01-01'");
      await review(ADMIN, ANA, "rejected", { reason: "Too blurry" });
      expect(await run(ANA, "select status, rejection_reason from public.verification_requests")).toEqual([
        { status: "rejected", rejection_reason: "Too blurry" },
      ]);
      await submit(ANA, `${ANA}/id-2.jpg`);
      const r = await request(ANA);
      expect(r).toMatchObject({
        status: "pending", rejection_reason: null, reviewed_by: null, reviewed_at: null, document_url: `${ANA}/id-2.jpg`,
      });
      expect((r.created_at as Date).getFullYear()).toBeGreaterThan(2020);
    });
  });

  // Both apps show profiles.verification_status, so it has to follow the request.
  describe("the status users see", () => {
    const status = async (uid: string) => {
      const { verified, verification_status } = await profile(uid);
      return { verified, verification_status };
    };
    const NONE = { verified: false, verification_status: "none" };
    const PENDING = { verified: false, verification_status: "pending" };
    const APPROVED = { verified: true, verification_status: "approved" };
    const REJECTED = { verified: false, verification_status: "rejected" };

    it("first submit: pending, for that user only", async () => {
      expect(await status(ANA)).toEqual(NONE);
      await submit(ANA);
      expect(await status(ANA)).toEqual(PENDING);
      expect(await status(BEN)).toEqual(NONE);
    });

    it("replacing the photo before a review: still pending", async () => {
      await submit(ANA);
      await submit(ANA, `${ANA}/id-2.jpg`);
      expect(await status(ANA)).toEqual(PENDING);
    });

    it("reject, resubmit, approve", async () => {
      await submit(ANA);
      await review(ADMIN, ANA, "rejected", { reason: "Too blurry" });
      expect(await status(ANA)).toEqual(REJECTED);
      await submit(ANA, `${ANA}/id-2.jpg`);
      expect(await status(ANA)).toEqual(PENDING);
      await review(ADMIN, ANA, "approved");
      expect(await status(ANA)).toEqual(APPROVED);
    });

    it("a refused submit changes nothing", async () => {
      await expect(submit(ANA, `${BEN}/id-1.jpg`)).rejects.toThrow(DENIED);
      expect(await status(ANA)).toEqual(NONE);
    });

    it.each([
      ["approved", null, APPROVED],
      ["rejected", "Expired ID", REJECTED],
    ])("a verified user who resubmits stays verified until an admin decides: %s", async (decision, reason, after) => {
      await submit(ANA);
      await review(ADMIN, ANA, "approved");
      await submit(ANA, `${ANA}/id-2.jpg`);
      expect(await status(ANA)).toEqual(APPROVED);
      expect((await list(ADMIN, "pending")).map((r) => r.document_url)).toEqual([`${ANA}/id-2.jpg`]);
      await review(ADMIN, ANA, decision, { reason });
      expect(await status(ANA)).toEqual(after);
    });
  });

  describe("non-admins get nothing", () => {
    beforeEach(async () => {
      await submit(ANA);
      await db.query("insert into storage.objects values ('id-documents', $1)", [`${ANA}/id-1.jpg`]);
    });

    it("signed-in user", async () => {
      expect(await run(BEN, "select public.is_admin() as admin")).toEqual([{ admin: false }]);
      await expect(list(BEN)).rejects.toThrow("admins only");
      await expect(review(BEN, ANA, "approved")).rejects.toThrow("admins only");
      await expect(review(ANA, ANA, "approved")).rejects.toThrow("admins only");
      expect(await run(BEN, "select * from public.verification_requests")).toEqual([]);
      expect(await run(BEN, "select * from storage.objects")).toEqual([]);
      expect((await request(ANA)).status).toBe("pending");
    });

    it("signed out", async () => {
      await expect(run(null, "select public.is_admin()")).rejects.toThrow(DENIED);
      await expect(list(null)).rejects.toThrow(DENIED);
      await expect(review(null, ANA, "approved")).rejects.toThrow(DENIED);
      expect(await run(null, "select * from storage.objects")).toEqual([]);
    });

    it("a removed admin loses access", async () => {
      await db.query("delete from public.admins where user_id = $1", [ADMIN]);
      await expect(list(ADMIN)).rejects.toThrow("admins only");
      expect(await run(ADMIN, "select * from storage.objects")).toEqual([]);
    });
  });

  describe("admins", () => {
    beforeEach(async () => {
      await submit(ANA);
      await submit(BEN);
    });

    it("can read ID photos", async () => {
      await db.query("insert into storage.objects values ('id-documents', $1)", [`${ANA}/id-1.jpg`]);
      expect(await run(ADMIN, "select name from storage.objects")).toEqual([{ name: `${ANA}/id-1.jpg` }]);
    });

    it("see pending first, and can filter and search by email or name", async () => {
      await review(ADMIN, ANA, "approved");
      expect((await list(ADMIN)).map((r) => [r.email, r.status])).toEqual([
        ["ben@example.test", "pending"],
        ["ana@example.test", "approved"],
      ]);
      expect((await list(ADMIN, "approved")).map((r) => r.email)).toEqual(["ana@example.test"]);
      expect((await list(ADMIN, null, " BEN@Example ")).map((r) => r.display_name)).toEqual(["Ben Test"]);
      expect((await list(ADMIN, null, "ana t")).map((r) => r.email)).toEqual(["ana@example.test"]);
      expect(await list(ADMIN, null, "%")).toEqual([]);
    });

    it("approve: verifies the profile and unlocks messaging", async () => {
      await expect(run(ANA, "select public.get_or_create_conversation($1)", [BEN])).rejects.toThrow("verify your identity");
      await review(ADMIN, ANA, "approved");
      expect(await request(ANA)).toMatchObject({
        status: "approved", reviewed_by: ADMIN, reviewed_at: expect.any(Date), rejection_reason: null,
      });
      expect(await profile(ANA)).toMatchObject({ verified: true, verification_status: "approved" });
      await run(ANA, "select public.get_or_create_conversation($1)", [BEN]);
    });

    it("reject: stores the reason", async () => {
      await review(ADMIN, BEN, "rejected", { reason: "  The photo is blurry  " });
      expect(await request(BEN)).toMatchObject({
        status: "rejected", reviewed_by: ADMIN, reviewed_at: expect.any(Date), rejection_reason: "The photo is blurry",
      });
      expect(await profile(BEN)).toMatchObject({ verified: false, verification_status: "rejected" });
    });

    it("reject: needs a reason of a sensible length", async () => {
      await expect(review(ADMIN, BEN, "rejected")).rejects.toThrow("needs a reason");
      await expect(review(ADMIN, BEN, "rejected", { reason: "   " })).rejects.toThrow("needs a reason");
      await expect(review(ADMIN, BEN, "rejected", { reason: "x".repeat(501) })).rejects.toThrow("too long");
      expect((await request(BEN)).status).toBe("pending");
    });

    it("can correct a decision", async () => {
      await review(ADMIN, ANA, "approved");
      await review(ADMIN, ANA, "rejected", { reason: "Approved by mistake" });
      expect(await profile(ANA)).toMatchObject({ verified: false, verification_status: "rejected" });
      await review(ADMIN, ANA, "approved");
      expect((await request(ANA)).rejection_reason).toBeNull();
      expect((await profile(ANA)).verified).toBe(true);
    });

    it("can't decide on a photo or status that changed since they opened it", async () => {
      await submit(ANA, `${ANA}/id-2.jpg`);
      await expect(review(ADMIN, ANA, "approved", { document: `${ANA}/id-1.jpg` })).rejects.toThrow("changed since");
      await review(ADMIN, ANA, "rejected", { reason: "No" });
      await expect(review(ADMIN, ANA, "approved", { current: "pending" })).rejects.toThrow("changed since");
      await expect(review(ADMIN, BEN, "pending", { current: "approved" })).rejects.toThrow("invalid decision");
    });

    it("a reviewer's account can be deleted; their reviews stay", async () => {
      await review(ADMIN, ANA, "approved");
      await db.query("delete from auth.users where id = $1", [ADMIN]);
      expect(await request(ANA)).toMatchObject({ status: "approved", reviewed_by: null });
      expect((await profile(ANA)).verified).toBe(true);
      expect((await db.query("select * from public.admins")).rows).toEqual([]);
    });
  });
});

const migrate = (name: string) => db.exec(readFileSync(`../supabase/migrations/${name}.sql`, "utf8"));

it("the pending migration corrects requests already waiting, and nothing else", async () => {
  await setUp("migrations");
  await db.query("insert into public.admins (user_id) values ($1)", [ADMIN]);
  const statuses = async () =>
    (await db.query("select display_name, verified, verification_status as status from public.profiles order by 1")).rows;

  // Ana waits after a rejection, Ben is verified and waits on a new ID, Owner never submitted.
  await submit(ANA);
  await submit(BEN);
  await review(ADMIN, BEN, "approved");
  await submit(BEN, `${BEN}/id-2.jpg`);
  await db.query("update public.profiles set verification_status = 'rejected' where id = $1", [ANA]);

  const expected = [
    { display_name: "Ana Test", verified: false, status: "pending" },
    { display_name: "Ben Test", verified: true, status: "approved" },
    { display_name: "Owner", verified: false, status: "none" },
  ];
  await migrate("20261226010000_verification_pending");
  expect(await statuses()).toEqual(expected);

  // Decided requests are left alone when it runs again.
  await review(ADMIN, ANA, "rejected", { reason: "Too blurry" });
  await migrate("20261226010000_verification_pending");
  expect((await profile(ANA)).verification_status).toBe("rejected");
});

it("the migrations can be run twice", async () => {
  await setUp("migrations");
  await migrate("20261226000000_admin_verification");
  await migrate("20261226010000_verification_pending");
  await submit(ANA);
  await expect(run(ANA, "update public.profiles set verified = true where id = $1", [ANA])).rejects.toThrow(DENIED);
});
