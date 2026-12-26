// In-app account deletion (Apple 5.1.1(v) + Google Play requirement).
//
// Replaces the `delete_account()` SQL function: Supabase rejects direct SQL
// deletes on storage tables, so files have to go through the Storage API.
//
// Order matters: files first, then the auth user. If a file can't be removed
// we stop with the account intact, so the user can retry and we never leave an
// ID photo behind with no account attached to it. Deleting the auth user
// cascades to the profile and every row it owns.
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const BUCKETS = ["avatars", "id-documents"];
const PAGE_SIZE = 100;

async function listFiles(admin: SupabaseClient, bucket: string, folder: string): Promise<string[]> {
  const paths: string[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await admin.storage
      .from(bucket)
      .list(folder, { limit: PAGE_SIZE, offset });
    if (error) throw error;
    for (const entry of data) {
      const path = `${folder}/${entry.name}`;
      // Folders come back without an id.
      if (entry.id) paths.push(path);
      else paths.push(...(await listFiles(admin, bucket, path)));
    }
    if (data.length < PAGE_SIZE) return paths;
  }
}

async function removeFiles(admin: SupabaseClient, bucket: string, uid: string) {
  const paths = await listFiles(admin, bucket, uid);
  for (let i = 0; i < paths.length; i += PAGE_SIZE) {
    const { error } = await admin.storage.from(bucket).remove(paths.slice(i, i + PAGE_SIZE));
    if (error) throw error;
  }
}

export async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

  const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "not authenticated" }, 401);

  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );

  // The id comes only from the verified token: callers can only delete themselves.
  const { data, error: authError } = await admin.auth.getUser(token);
  if (authError || !data.user) return json({ error: "not authenticated" }, 401);
  const uid = data.user.id;

  try {
    for (const bucket of BUCKETS) await removeFiles(admin, bucket, uid);
    const { error } = await admin.auth.admin.deleteUser(uid);
    if (error) throw error;
  } catch (e) {
    console.error("delete-account failed", uid, e);
    return json({ error: "could not delete account" }, 500);
  }
  return json({ ok: true }, 200);
}

function json(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "content-type": "application/json" },
  });
}

if (import.meta.main) Deno.serve(handler);
