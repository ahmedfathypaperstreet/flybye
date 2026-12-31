import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const { db, toast, queueMutation, cacheMessages, cacheTravelers, toHeadshot, upload } = vi.hoisted(() => ({
  db: {
    rows: {} as Record<string, Row | null>,
    travelers: [] as Row[],
    inserts: [] as [string, Row][],
    errors: {} as Record<string, { code: string; message: string } | undefined>,
  },
  toast: vi.fn(), queueMutation: vi.fn(), cacheMessages: vi.fn(), cacheTravelers: vi.fn(),
  toHeadshot: vi.fn(), upload: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => {
  const from = (table: string) => {
    const query: Record<string, unknown> = {
      maybeSingle: async () => ({ data: db.rows[table] ?? null, error: null }),
      order: async () => ({ data: [], error: null }),
      insert: async (row: Row) => {
        db.inserts.push([table, row]);
        return { error: db.errors[table] ?? null };
      },
    };
    for (const step of ["select", "eq", "update"]) query[step] = () => query;
    return query;
  };
  const channel = { on: () => channel, subscribe: () => channel };
  return {
    supabase: {
      from, channel: () => channel, removeChannel: vi.fn(),
      rpc: async () => ({ data: db.travelers, error: null }),
      auth: {
        onAuthStateChange: (cb: (event: string, session: unknown) => void) =>
          cb("INITIAL_SESSION", { access_token: "ana-token" }),
      },
      storage: { from: () => ({ upload, getPublicUrl: (path: string) => ({ data: { publicUrl: `https://x/${path}` } }) }) },
    },
  };
});
const user = { id: "ana-1" };
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user, loading: false, signOut: vi.fn() }) }));
vi.mock("@/hooks/useVerificationStatus", () => ({ useVerificationStatus: () => ({ verified: true }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/lib/offlineCache", () => ({
  cacheTravelers, cacheMessages, getCachedTravelers: async () => [], getCachedMessages: async () => [],
}));
vi.mock("@/lib/syncQueue", () => ({ queueMutation }));
vi.mock("@/lib/headshot", () => ({ toHeadshot }));
vi.mock("@/components/Navbar", () => ({ default: () => null }));
vi.mock("@/components/TerminalMap", () => ({ default: () => null }));
vi.mock("@/components/VerificationStatusCard", () => ({ default: () => null }));

import Chat from "@/pages/Chat";
import Discover from "@/pages/Discover";
import Profile from "@/pages/Profile";

const person = (id: string, display_name: string) => ({
  id, display_name, avatar_url: null, bio: null, role: "PM", company: null,
  industry: null, intent: null, current_airport: "JFK", verified: true,
});

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollTo = vi.fn() as never;
  db.inserts = [];
  db.errors = {};
  db.rows = {
    conversations: { id: "conv-1", user_a_id: "ana-1", user_b_id: "ben-1" },
    profiles: { display_name: "Ben", avatar_url: null, current_airport: "JFK" },
  };
  db.travelers = [person("ben-1", "Ben"), person("cat-1", "Cat")];
  for (const mock of [toast, queueMutation, cacheMessages, cacheTravelers, toHeadshot, upload]) mock.mockReset();
});

const openForm = async (name: string, item: string) => {
  fireEvent.keyDown(await screen.findByRole("button", { name: `Report or block ${name}` }), { key: "Enter" });
  expect((await screen.findAllByRole("menuitem")).map((i) => i.textContent)).toEqual(["Report", "Report and block"]);
  fireEvent.click(screen.getByRole("menuitem", { name: item }));
  await screen.findByRole("dialog");
};
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const report = { reporter_id: "ana-1", reported_id: "ben-1", reason: "Spam or scam", details: null };
const blockRow = { blocker_id: "ana-1", blocked_id: "ben-1" };

describe("report and block from Discover", () => {
  beforeEach(() => { render(<MemoryRouter><Discover /></MemoryRouter>); });

  it("offers the mobile app's reasons and needs one", async () => {
    await openForm("Ben", "Report");
    expect(screen.getAllByRole("radio").map((r) => r.closest("label")!.textContent)).toEqual([
      "Spam or scam", "Harassment or threats", "Inappropriate content", "Fake or impersonation", "Other",
    ]);
    press("Report only");
    expect(await screen.findByRole("alert")).toHaveTextContent("Pick a reason.");
    expect(db.inserts).toEqual([]);
  });

  it("reporting saves the report, confirms, and keeps the card", async () => {
    await openForm("Ben", "Report");
    fireEvent.click(screen.getByLabelText("Other"));
    fireEvent.change(screen.getByLabelText("Details (optional)"), { target: { value: " rude " } });
    press("Report only");
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Reported." })));
    expect(db.inserts).toEqual([["reports", { ...report, reason: "Other", details: "rude" }]]);
    expect(screen.getByText("Ben")).toBeInTheDocument();
  });

  it("blocking also removes the card at once, and from the offline copy", async () => {
    await openForm("Ben", "Report and block");
    fireEvent.click(screen.getByLabelText("Spam or scam"));
    press("Report and block");
    await waitFor(() => expect(screen.queryByText("Ben")).toBeNull());
    expect(screen.getByText("Cat")).toBeInTheDocument();
    expect(db.inserts).toEqual([["reports", report], ["blocks", blockRow]]);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Reported and blocked." }));
    expect(cacheTravelers.mock.lastCall![0].map((t: Row) => t.id)).toEqual(["cat-1"]);
  });

  it("if only the block fails, a retry doesn't report twice", async () => {
    db.errors.blocks = { code: "500", message: "down" };
    await openForm("Ben", "Report and block");
    fireEvent.click(screen.getByLabelText("Spam or scam"));
    press("Report and block");
    expect(await screen.findByRole("alert")).toHaveTextContent(/blocking didn't work/);
    expect(toast).not.toHaveBeenCalled();
    db.errors = {};
    press("Report and block");
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(db.inserts.map(([table]) => table)).toEqual(["reports", "blocks", "blocks"]);
  });
});

describe("chat", () => {
  beforeEach(() => {
    render(
      <MemoryRouter initialEntries={["/chat/conv-1"]}>
        <Routes>
          <Route path="/chat/:conversationId" element={<Chat />} />
          <Route path="/matches" element={<p>Your Connections</p>} />
        </Routes>
      </MemoryRouter>,
    );
  });
  const write = async (text: string) => {
    const field = await screen.findByPlaceholderText("Type a message…");
    fireEvent.change(field, { target: { value: text } });
    fireEvent.submit(field.closest("form")!);
  };

  it("blocking returns to Connections and clears the offline copy", async () => {
    await openForm("Ben", "Report and block");
    fireEvent.click(screen.getByLabelText("Spam or scam"));
    press("Report and block");
    expect(await screen.findByText("Your Connections")).toBeInTheDocument();
    expect(db.inserts).toEqual([["reports", report], ["blocks", blockRow]]);
    expect(cacheMessages).toHaveBeenLastCalledWith("conv-1", []);
  });

  it("only reporting stays in the chat", async () => {
    await openForm("Ben", "Report");
    fireEvent.click(screen.getByLabelText("Spam or scam"));
    press("Report only");
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(screen.queryByText("Your Connections")).toBeNull();
  });

  it("a refused message says so and isn't queued", async () => {
    db.errors.messages = { code: "42501", message: "new row violates row-level security policy" };
    await write("hello?");
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "This message can't be delivered" })));
    expect(queueMutation).not.toHaveBeenCalled();
    expect(screen.queryByText("hello?")).toBeNull();
  });

  it("a connection problem is still queued", async () => {
    db.errors.messages = { code: "", message: "TypeError: Failed to fetch" };
    await write("hello?");
    await waitFor(() => expect(queueMutation).toHaveBeenCalled());
    expect(screen.getByText("hello?")).toBeInTheDocument();
  });
});

describe("location sharing", () => {
  const setVisibility = (state: string) => act(async () => {
    Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });

  it("sends the stop request when the app is hidden, even after leaving the chat, and only once", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    db.rows.location_shares = { user_id: "ana-1", airport: "JFK", is_active: true, last_seen_at: new Date().toISOString() };
    const chat = render(
      <MemoryRouter initialEntries={["/chat/conv-1"]}>
        <Routes><Route path="/chat/:conversationId" element={<Chat />} /></Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByRole("switch")).toBeChecked());
    expect(fetchMock).not.toHaveBeenCalled();
    chat.unmount();

    await setVisibility("hidden");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain("/rest/v1/location_shares?user_id=eq.ana-1");
    expect(init).toMatchObject({ method: "PATCH", keepalive: true, body: '{"is_active":false}' });
    expect(init.headers).toMatchObject({ Authorization: "Bearer ana-token" });

    await setVisibility("visible");
    await setVisibility("hidden");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await setVisibility("visible");
  });
});

describe("headshot", () => {
  const choose = async (file: File) => {
    const { container } = render(<MemoryRouter><Profile /></MemoryRouter>);
    await screen.findByText("Upload a photo");
    fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [file] } });
  };

  it("uploads the redrawn photo, never the original file", async () => {
    const redrawn = new Blob(["clean"], { type: "image/jpeg" });
    toHeadshot.mockResolvedValue(redrawn);
    upload.mockResolvedValue({ error: null });
    await choose(new File(["gps"], "me.png", { type: "image/png" }));
    await waitFor(() => expect(upload).toHaveBeenCalled());
    expect(upload.mock.calls[0][0]).toMatch(/^ana-1\/avatar-\d+\.jpg$/);
    expect(upload.mock.calls[0][1]).toBe(redrawn);
    expect(upload.mock.calls[0][2]).toMatchObject({ contentType: "image/jpeg" });
  });

  it("uploads nothing when the photo can't be read", async () => {
    toHeadshot.mockRejectedValue(new Error("not an image"));
    await choose(new File(["text"], "fake.jpg", { type: "image/jpeg" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't read that image" })));
    expect(upload).not.toHaveBeenCalled();
  });
});
