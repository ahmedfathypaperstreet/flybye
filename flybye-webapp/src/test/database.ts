/**
 * The project's real SQL running in an in-process Postgres (PGlite), with
 * minimal stand-ins for the parts Supabase provides: the auth and storage
 * schemas, the API roles and their default grants.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";

const sql = (file: string) =>
  readFileSync(path.resolve(__dirname, "../../../supabase", file), "utf8");

const SUPABASE_STANDINS = `
  create role anon; create role authenticated; create role service_role bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;

  create schema auth;
  grant usage on schema auth to anon, authenticated, service_role;
  create table auth.users (id uuid primary key, email varchar(255), raw_user_meta_data jsonb);
  create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.uid', true), '')::uuid $$;

  create schema storage;
  grant usage on schema storage to anon, authenticated, service_role;
  create table storage.buckets (id text primary key, name text, public boolean);
  create table storage.objects (bucket_id text, name text, primary key (bucket_id, name));
  alter table storage.objects enable row level security;
  grant all on storage.objects to anon, authenticated, service_role;
  create function storage.foldername(name text) returns text[] language sql immutable
    as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;

  create publication supabase_realtime;
`;

const BASE = [
  "migrations/20260816000000_unified_schema.sql",
  "migrations/20260816010000_delete_account.sql",
  // 20261102000000_demo_replies.sql needs pg_cron, which PGlite doesn't have.
];
const VERIFICATION = [
  ...BASE,
  "migrations/20261226000000_admin_verification.sql",
  "migrations/20261226010000_verification_pending.sql",
];
const DISCOVER = [
  ...VERIFICATION,
  "migrations/20261226020000_all_airports.sql",
  "migrations/20261227000000_discover_privacy_and_flight_checks.sql",
  "migrations/20261228000000_linkedin_check.sql",
];
const SAFETY = [
  ...DISCOVER,
  "migrations/20261231000000_two_way_blocks.sql",
  "migrations/20261231010000_fake_names.sql",
];
const FLIGHTS = [
  ...SAFETY,
  "migrations/20261231020000_airport_time_zones.sql",
  "migrations/20261231030000_flight_rules.sql",
];
const CHAT = [...FLIGHTS, "migrations/20261231040000_chat_unread.sql"];
const SCHEMAS = {
  before: BASE,
  beforeDiscover: VERIFICATION,
  beforeSafety: DISCOVER,
  beforeFlights: SAFETY,
  beforeChat: FLIGHTS,
  beforeProfiles: CHAT,
  migrations: [...CHAT, "migrations/20261231050000_complete_profiles.sql"],
  fresh: ["apply_fresh.sql"],
};

export type Schema = keyof typeof SCHEMAS;

export async function createDatabase(schema: Schema) {
  const db = await PGlite.create({ extensions: { pg_trgm, uuid_ossp } });
  await db.exec(SUPABASE_STANDINS);
  for (const file of SCHEMAS[schema]) await db.exec(sql(file));
  return db;
}

/** Runs queries the way the API does for a signed-in user (or `null` = signed out). */
export const as = <T>(db: PGlite, uid: string | null, run: (tx: Transaction) => Promise<T>) =>
  db.transaction(async (tx) => {
    await tx.query("select set_config('request.uid', $1, true)", [uid ?? ""]);
    await tx.exec(`set local role ${uid ? "authenticated" : "anon"}`);
    return run(tx);
  });
