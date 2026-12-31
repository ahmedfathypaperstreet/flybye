import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
type Answer = { error: { code: string; message: string } | null; status: number; data?: Row };

/** A stand-in server: tables, a live connection and an answer for every send. */
const { server, toast } = vi.hoisted(() => ({
  server: {
    conversations: [] as Row[],
    conversationError: null as Row | null,
    profiles: {} as Record<string, Row>,
    messages: [] as Row[],
    sent: [] as Row[],
    answer: (() => null) as (row: Row) => Answer | null | Promise<Answer | null>,
    rpc: vi.fn(),
    listeners: [] as { event: string; run: (payload: { new: Row }) => void }[],
    sessionUser: "ana-1" as string | null,
    upserts: [] as Row[],
  },
  toast: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => {
  const from = (table: string) => {
    const filters: [string, unknown][] = [];
    let inserted: Row | null = null;
    const matching = () => {
      const rows = table === "profiles" ? Object.values(server.profiles)
        : table === "messages" ? server.messages
        : table === "conversations" ? server.conversations : [];
      return rows.filter((r) => filters.every(([k, v]) => r[k] === v));
    };
    const result = async (single: boolean) => {
      if (inserted) {
        const row = inserted;
        server.sent.push(row);
        const answer = await server.answer(row);
        if (answer) return { data: null, ...answer };
        const saved = { created_at: new Date().toISOString(), read_at: null, ...row };
        server.messages.push(saved);
        return { data: saved, error: null, status: 201 };
      }
      if (table === "conversations" && server.conversationError) return { data: null, error: server.conversationError };
      const rows = matching().map((r) => ({ ...r }));
      return { data: single ? rows[0] ?? null : rows, error: null };
    };
    const query: Record<string, unknown> = {
      eq: (k: string, v: unknown) => { filters.push([k, v]); return query; },
      in: () => query,
      insert: (row: Row) => { inserted = row; return query; },
      upsert: (row: Row) => { server.upserts.push(row); return { select: () => ({ single: async () => ({ data: row, error: null }) }) }; },
      maybeSingle: () => result(true),
      single: () => result(true),
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => result(false).then(ok, bad),
    };
    for (const step of ["select", "order", "limit", "or", "abortSignal", "update"]) query[step] = () => query;
    return query;
  };
  const makeChannel = () => {
    const mine: typeof server.listeners = [];
    const channel = {
      mine,
      on: (_: string, { event }: { event: string }, run: (p: { new: Row }) => void) => {
        mine.push({ event, run });
        server.listeners.push(mine[mine.length - 1]);
        return channel;
      },
      subscribe: () => channel,
    };
    return channel;
  };
  return {
    supabase: {
      from,
      rpc: server.rpc,
      channel: makeChannel,
      removeChannel: (c: ReturnType<typeof makeChannel>) => {
        server.listeners = server.listeners.filter((l) => !c.mine.includes(l));
      },
      auth: {
        getSession: async () => ({ data: { session: server.sessionUser ? { user: { id: server.sessionUser } } : null } }),
        onAuthStateChange: () => {},
      },
    },
  };
});
const auth = vi.hoisted(() => ({ user: { id: "ana-1" } as { id: string } | null }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: auth.user, loading: false, signOut: vi.fn() }) }));
vi.mock("@/hooks/useVerificationStatus", () => ({ useVerificationStatus: () => ({ verified: true }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

import ConnectionBanner from "@/components/ConnectionBanner";
import UnreadProvider from "@/components/UnreadProvider";
import { deleteMutation, enqueueMutation, getQueuedMutations } from "@/lib/offlineCache";
import { flushMutationQueue } from "@/lib/syncQueue";
import Chat from "@/pages/Chat";
import Matches from "@/pages/Matches";

const refused = { error: { code: "42501", message: "new row violates row-level security policy" }, status: 403 };
const noConnection = { error: { code: "", message: "TypeError: Failed to fetch" }, status: 0 };

const message = (id: string, sender_id: string, body: string, more: Row = {}) => ({
  id, conversation_id: "conv-1", sender_id, body, created_at: `2026-12-31T10:0${id.slice(-1)}:00Z`, read_at: null, ...more,
});
const setOnline = (online: boolean) => act(async () => {
  Object.defineProperty(navigator, "onLine", { value: online, configurable: true });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
});
const setVisible = (state: "visible" | "hidden") => act(async () => {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
});
/** Another person sends something: it's saved, then announced. */
const arrive = (row: Row) => act(async () => {
  server.messages.push(row);
  for (const l of server.listeners.filter((l) => l.event === "INSERT")) l.run({ new: { ...row } });
});
const open = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <UnreadProvider>
      <ConnectionBanner />
      <Routes>
        <Route path="/chat/:conversationId" element={<Chat />} />
        <Route path="/matches" element={<Matches />} />
        <Route path="/login" element={<p>Log in page</p>} />
      </Routes>
    </UnreadProvider>
  </MemoryRouter>,
);
const write = async (text: string) => {
  const field = await screen.findByPlaceholderText("Type a message…");
  fireEvent.change(field, { target: { value: text } });
  await act(async () => { fireEvent.submit(field.closest("form")!); });
};
/** The whole bubble, with its status line. */
const bubble = async (text: string) => (await screen.findByText(text)).parentElement!;
const connections = () => screen.getAllByRole("link", { name: /Connections/ })[0];
const bodies = () => server.sent.map((m) => m.body);

beforeEach(async () => {
  Element.prototype.scrollTo = vi.fn() as never;
  Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  document.title = "FlyBye";
  for (const m of await getQueuedMutations()) await deleteMutation(m.id!);
  auth.user = { id: "ana-1" };
  Object.assign(server, {
    conversations: [{ id: "conv-1", user_a_id: "ana-1", user_b_id: "ben-1", last_message_at: null }],
    conversationError: null,
    profiles: {
      ana: { id: "ana-1", current_airport: "LHR", present_until: null, home_airport: "CAI" },
      ben: { id: "ben-1", display_name: "Ben", avatar_url: null, current_airport: "JFK" },
    },
    messages: [], sent: [], answer: () => null, listeners: [], sessionUser: "ana-1", upserts: [],
  });
  toast.mockReset();
  server.rpc.mockReset().mockImplementation(async (name: string) => {
    const unread = server.messages.filter((m) => m.sender_id !== "ana-1" && !m.read_at);
    if (name === "mark_conversation_read") unread.forEach((m) => { m.read_at = "2026-12-31T11:00:00Z"; });
    if (name !== "unread_counts") return { data: null, error: null };
    const counts: Record<string, number> = {};
    for (const m of unread) counts[m.conversation_id as string] = (counts[m.conversation_id as string] ?? 0) + 1;
    return { data: Object.entries(counts).map(([conversation_id, n]) => ({ conversation_id, unread: n })), error: null };
  });
});

describe("sending", () => {
  it("a delivered message says Sent, then Read once the other person opens it", async () => {
    open("/chat/conv-1");
    await write("hello");
    await waitFor(async () => expect(await bubble("hello")).toHaveTextContent("Sent"));
    expect(await getQueuedMutations()).toEqual([]);

    const row = { ...server.messages[0], read_at: "2026-12-31T11:00:00Z" };
    await act(async () => { server.listeners.filter((l) => l.event === "UPDATE").forEach((l) => l.run({ new: row })); });
    expect(await bubble("hello")).toHaveTextContent("Read");
    expect(screen.getAllByText("hello")).toHaveLength(1);
  });

  it("offline, it says it's waiting; back online it's sent once, in order", async () => {
    open("/chat/conv-1");
    await screen.findByText("Ben");
    await setOnline(false);
    await write("one");
    await write("two");
    expect(await bubble("one")).toHaveTextContent("Not sent yet. Will send when you're back online");
    expect(server.sent).toEqual([]);

    await setOnline(true);
    await waitFor(async () => expect(await bubble("two")).toHaveTextContent("Sent"));
    expect(bodies()).toEqual(["one", "two"]);
    expect(toast).not.toHaveBeenCalled();
  });

  it("a waiting message is still there after leaving the chat", async () => {
    const chat = open("/chat/conv-1");
    await screen.findByText("Ben");
    await setOnline(false);
    await write("later");
    chat.unmount();
    open("/chat/conv-1");
    expect(await bubble("later")).toHaveTextContent("Not sent yet");
  });

  it("a connection problem while online keeps it, however often it fails, with the same id", async () => {
    server.answer = () => noConnection;
    open("/chat/conv-1");
    await write("stuck");
    await waitFor(async () => expect(await bubble("stuck")).toHaveTextContent("Not sent yet. Trying again…"));
    for (let i = 0; i < 8; i++) await act(async () => { await flushMutationQueue(); });
    expect(await getQueuedMutations()).toHaveLength(1);
    expect(toast).not.toHaveBeenCalled();

    server.answer = () => null;
    await act(async () => { await flushMutationQueue(); });
    expect(await bubble("stuck")).toHaveTextContent("Sent");
    expect(new Set(server.sent.map((m) => m.id)).size).toBe(1);
  });

  it("a later message waits for an earlier one that can't get through", async () => {
    server.answer = () => noConnection;
    open("/chat/conv-1");
    await write("first");
    await write("second");
    await waitFor(() => expect(bodies()).toContain("first"));
    expect(bodies()).not.toContain("second");
  });

  it("an answer lost on the way doesn't make a delivered message fail", async () => {
    server.answer = (row) => {
      server.messages.push({ created_at: "2026-12-31T10:00:00Z", read_at: null, ...row });
      server.answer = () => ({ error: { code: "23505", message: "duplicate key" }, status: 409 });
      return noConnection;
    };
    open("/chat/conv-1");
    await write("once");
    await waitFor(() => expect(bodies()).toEqual(["once"]));
    await act(async () => { await flushMutationQueue(); });
    await waitFor(async () => expect(await bubble("once")).toHaveTextContent("Sent"));
    expect(screen.getAllByText("once")).toHaveLength(1);
    expect(await getQueuedMutations()).toEqual([]);
  });

  it("a refused message says so, isn't retried by itself, and can be deleted", async () => {
    server.answer = () => refused;
    open("/chat/conv-1");
    await write("hello?");
    await waitFor(async () => expect(await bubble("hello?")).toHaveTextContent("Not delivered"));
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "This message can't be delivered" }));
    await act(async () => { await flushMutationQueue(); });
    expect(server.sent).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByText("hello?")).toBeNull());
    expect(await getQueuedMutations()).toEqual([]);
  });

  it("Try again sends a refused message once more", async () => {
    server.answer = () => refused;
    open("/chat/conv-1");
    await write("hello?");
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(server.sent).toHaveLength(2));
    server.answer = () => null;
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(async () => expect(await bubble("hello?")).toHaveTextContent("Sent"));
  });

  it("queued offline to someone who blocked you meanwhile: refused at once, not after five tries", async () => {
    open("/chat/conv-1");
    await screen.findByText("Ben");
    await setOnline(false);
    await write("are you there?");
    server.answer = () => refused;
    server.conversations = [];
    await setOnline(true);
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "This message can't be delivered", description: "“are you there?”",
    })));
    expect(server.sent).toHaveLength(1);
  });

  it.each([
    ["the server is down", { error: { code: "XX000", message: "oops" }, status: 500 }],
    ["the session ran out", { error: { code: "42501", message: "permission denied" }, status: 401 }],
    ["a proxy answered", { error: { code: "", message: "<html>" }, status: 403 }],
  ])("%s: not treated as refused", async (_, answer) => {
    server.answer = () => answer;
    open("/chat/conv-1");
    await write("hi");
    await waitFor(async () => expect(await bubble("hi")).toHaveTextContent("Trying again"));
  });

  it("someone else's waiting messages aren't sent from this account", async () => {
    await enqueueMutation({ kind: "message", payload: { id: "x", conversation_id: "conv-1", sender_id: "cat-1", body: "secret" } });
    open("/chat/conv-1");
    await screen.findByText("Ben");
    await act(async () => { await flushMutationQueue(); });
    expect(server.sent).toEqual([]);
    expect(screen.queryByText("secret")).toBeNull();
    expect(await getQueuedMutations()).toHaveLength(1);
  });

  it("messages queued by the previous version of the site are sent too, with an id", async () => {
    await enqueueMutation({ kind: "message", payload: { conversation_id: "conv-1", sender_id: "ana-1", body: "old" } });
    open("/chat/conv-1");
    await waitFor(async () => expect(await bubble("old")).toHaveTextContent("Sent"));
    expect(server.sent[0].id).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("answers that prove nothing, and conversations that are stuck", () => {
  it("an empty answer doesn't count as delivered", async () => {
    server.answer = () => ({ error: null, status: 200 });
    open("/chat/conv-1");
    await write("hi");
    await waitFor(async () => expect(await bubble("hi")).toHaveTextContent("Trying again"));
    expect(await getQueuedMutations()).toHaveLength(1);
  });

  it("a stuck message holds up only its own conversation, and can be deleted", async () => {
    server.answer = (row) => (row.conversation_id === "conv-1" ? noConnection : null);
    open("/chat/conv-1");
    await write("stuck");
    await enqueueMutation({ kind: "message", payload: { id: "other", conversation_id: "conv-2", sender_id: "ana-1", body: "elsewhere" } });
    await act(async () => { await flushMutationQueue(); });
    expect(server.messages.map((m) => m.body)).toEqual(["elsewhere"]);
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByText("stuck")).toBeNull());
    expect(await getQueuedMutations()).toEqual([]);
  });
});

describe("the chat itself", () => {
  it("messages hidden by a block leave the screen", async () => {
    server.messages = [message("m1", "ben-1", "before the block")];
    open("/chat/conv-1");
    await screen.findByText("before the block");
    server.messages = [];
    await setVisible("visible");
    await waitFor(() => expect(screen.queryByText("before the block")).toBeNull());
  });

  it("losing the connection doesn't close it", async () => {
    server.conversationError = { message: "TypeError: Failed to fetch" };
    open("/chat/conv-1");
    await screen.findByPlaceholderText("Type a message…");
    expect(toast).not.toHaveBeenCalled();
  });

  it("long words break inside the bubble", async () => {
    server.messages = [message("m1", "ben-1", "x".repeat(300))];
    open("/chat/conv-1");
    expect(await screen.findByText("x".repeat(300))).toHaveClass("[overflow-wrap:anywhere]");
  });

  it("shares the user's own airport, not the other person's", async () => {
    open("/chat/conv-1");
    const toggle = await screen.findByRole("switch");
    await waitFor(() => { fireEvent.click(toggle); expect(server.upserts).not.toEqual([]); });
    expect(server.upserts[0]).toMatchObject({ user_id: "ana-1", airport: "LHR", is_active: true });
  });

  it("asks for a flight when the user isn't at an airport, instead of sharing their home airport", async () => {
    server.profiles.ana.current_airport = null;
    open("/chat/conv-1");
    fireEvent.click(await screen.findByRole("switch"));
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Add your flight first" }));
    expect(server.upserts).toEqual([]);
  });
});

describe("unread", () => {
  it("shows on Connections, in the list and in the tab title when a message arrives", async () => {
    open("/matches");
    await screen.findByText("Ben");
    expect(document.title).toBe("FlyBye");
    await arrive(message("m1", "ben-1", "hi Ana"));
    await waitFor(() => expect(document.title).toBe("(1) FlyBye"), { timeout: 3000 });
    expect(connections()).toHaveTextContent("1 unread");
    expect(screen.getByRole("button", { name: "Toggle menu, 1 unread" })).toBeInTheDocument();
    const row = screen.getByRole("link", { name: /Ben/ });
    await waitFor(() => expect(within(row).getByText("hi Ana")).toBeInTheDocument());
    expect(row).toHaveTextContent("1 unread");
  });

  it("clears when the conversation is opened", async () => {
    server.messages = [message("m1", "ben-1", "hi"), message("m2", "ben-1", "again")];
    open("/matches");
    await waitFor(() => expect(document.title).toBe("(2) FlyBye"));
    fireEvent.click(await screen.findByRole("link", { name: /Ben/ }));
    await screen.findByText("again");
    await waitFor(() => expect(document.title).toBe("FlyBye"));
    expect(server.rpc).toHaveBeenCalledWith("mark_conversation_read", { conv: "conv-1" });
    expect(connections()).not.toHaveTextContent("unread");
  });

  it("a message arriving in an open chat is read at once, but not while the tab is hidden", async () => {
    open("/chat/conv-1");
    await screen.findByText("Ben");
    await setVisible("hidden");
    await arrive(message("m1", "ben-1", "psst"));
    await waitFor(() => expect(document.title).toBe("(1) FlyBye"), { timeout: 3000 });
    expect(server.messages[0].read_at).toBeNull();

    await setVisible("visible");
    await waitFor(() => expect(document.title).toBe("FlyBye"));
    await arrive(message("m2", "ben-1", "back?"));
    await waitFor(() => expect(server.messages[1].read_at).not.toBeNull());
  });

  it("goes away on signing out, and stays as it was while offline", async () => {
    server.messages = [message("m1", "ben-1", "hi")];
    const tree = (
      <MemoryRouter><UnreadProvider><p>page</p></UnreadProvider></MemoryRouter>
    );
    const page = render(tree);
    await waitFor(() => expect(document.title).toBe("(1) FlyBye"));
    server.rpc.mockResolvedValue({ data: null, error: { message: "Failed to fetch" } });
    await setVisible("visible");
    await act(async () => { await new Promise((r) => setTimeout(r, 700)); });
    expect(document.title).toBe("(1) FlyBye");
    auth.user = null;
    page.rerender(<MemoryRouter><UnreadProvider><p>page</p></UnreadProvider></MemoryRouter>);
    await waitFor(() => expect(document.title).toBe("FlyBye"));
  });
});
