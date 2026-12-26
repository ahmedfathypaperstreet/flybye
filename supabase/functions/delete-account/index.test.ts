// Runs the real handler + supabase-js against a fake Supabase HTTP server.
//   deno test --allow-net --allow-env supabase/functions/delete-account
import { assertEquals } from "jsr:@std/assert@1";
import { handler } from "./index.ts";

const UID = "11111111-1111-1111-1111-111111111111";

async function run(
  { files = {}, failRemove = false, token = "good", method = "POST" }: {
    files?: Record<string, string[]>;
    failRemove?: boolean;
    token?: string | null;
    method?: string;
  },
) {
  const removed: Record<string, string[]> = {};
  const deletedUsers: string[] = [];
  const server = Deno.serve({ port: 0, onListen() {} }, async (req) => {
    const { pathname } = new URL(req.url);
    if (pathname === "/auth/v1/user") {
      return req.headers.get("authorization") === "Bearer good"
        ? Response.json({ id: UID, aud: "authenticated" })
        : Response.json({ msg: "invalid JWT" }, { status: 401 });
    }
    if (pathname.startsWith("/auth/v1/admin/users/") && req.method === "DELETE") {
      deletedUsers.push(pathname.split("/").pop()!);
      return Response.json({});
    }
    const list = pathname.match(/^\/storage\/v1\/object\/list\/(.+)$/);
    if (list) {
      const { prefix, limit, offset } = await req.json();
      const names = new Map<string, boolean>();
      for (const f of files[list[1]] ?? []) {
        if (!f.startsWith(prefix + "/")) continue;
        const [head, ...rest] = f.slice(prefix.length + 1).split("/");
        names.set(head, rest.length === 0);
      }
      const page = [...names].slice(offset, offset + limit);
      return Response.json(page.map(([name, isFile]) => ({ name, id: isFile ? name : null })));
    }
    const remove = pathname.match(/^\/storage\/v1\/object\/([^/]+)$/);
    if (remove && req.method === "DELETE") {
      if (failRemove) return Response.json({ message: "boom" }, { status: 500 });
      const { prefixes } = await req.json();
      (removed[remove[1]] ??= []).push(...prefixes);
      return Response.json([]);
    }
    return new Response(`unexpected ${req.method} ${pathname}`, { status: 418 });
  });
  Deno.env.set("SUPABASE_URL", `http://localhost:${server.addr.port}`);
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service");
  const res = await handler(
    new Request("http://fn/", {
      method,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    }),
  );
  await res.body?.cancel();
  await server.shutdown();
  return { status: res.status, cors: res.headers.get("access-control-allow-origin"), removed, deletedUsers };
}

const opts = { sanitizeResources: false, sanitizeOps: false };

Deno.test("removes only the caller's files, then the user", opts, async () => {
  const many = Array.from({ length: 230 }, (_, i) => `${UID}/avatar-${i}.jpg`);
  const r = await run({
    files: {
      avatars: [...many, "someone-else/avatar.jpg"],
      "id-documents": [`${UID}/id-1.jpg`, `${UID}/nested/id-2.jpg`],
    },
  });
  assertEquals(r.status, 200);
  assertEquals(r.removed.avatars.sort(), many.sort());
  assertEquals(r.removed["id-documents"].sort(), [`${UID}/id-1.jpg`, `${UID}/nested/id-2.jpg`]);
  assertEquals(r.deletedUsers, [UID]);
});

Deno.test("works for a user with no files", opts, async () => {
  const r = await run({});
  assertEquals([r.status, r.deletedUsers], [200, [UID]]);
});

Deno.test("keeps the account when a file can't be removed", opts, async () => {
  const r = await run({ files: { "id-documents": [`${UID}/id-1.jpg`] }, failRemove: true });
  assertEquals([r.status, r.deletedUsers], [500, []]);
});

Deno.test("rejects missing and invalid tokens", opts, async () => {
  for (const token of [null, "bad"]) {
    const r = await run({ token });
    assertEquals([r.status, r.deletedUsers], [401, []]);
  }
});

Deno.test("answers the browser's CORS preflight", opts, async () => {
  const r = await run({ method: "OPTIONS", token: null });
  assertEquals([r.status, r.cors, r.deletedUsers], [200, "*", []]);
});
