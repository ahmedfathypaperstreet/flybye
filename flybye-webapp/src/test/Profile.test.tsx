import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, Link, RouterProvider } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const { db, auth, toast } = vi.hoisted(() => ({
  db: { row: null as Row | null, saves: [] as Row[], error: null as { message: string } | null },
  auth: { user: { id: "ana-1" } as { id: string } | null },
  toast: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => {
  const query = {
    select: () => query, eq: () => query,
    maybeSingle: async () => ({ data: db.row, error: db.row ? null : { message: "TypeError: Failed to fetch" } }),
  };
  const update = (row: Row) => ({
    eq: async () => {
      if (!db.error) db.saves.push(row);
      return { error: db.error };
    },
  });
  return {
    supabase: {
      from: () => ({ ...query, update }),
      storage: { from: () => ({ getPublicUrl: (path: string) => ({ data: { publicUrl: `https://files.test/${path}` } }) }) },
    },
  };
});
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: auth.user, loading: false, signOut: vi.fn() }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/components/Navbar", () => ({ default: () => <Link to="/discover">Discover</Link> }));
vi.mock("@/components/VerificationStatusCard", () => ({ default: () => null }));

import Profile from "@/pages/Profile";

const complete = {
  display_name: "Ana", role: "PM", company: "Acme", industry: null, intent: null,
  linkedin_url: null, bio: null, avatar_url: "ana-1/avatar.jpg", home_airport: null,
};
const open = async () => {
  const router = createMemoryRouter(
    [{ path: "/profile", element: <Profile /> }, { path: "*", element: <p>another page</p> }],
    { initialEntries: ["/flights", "/profile"], initialIndex: 1 },
  );
  const page = render(<RouterProvider router={router} />);
  await screen.findByLabelText(/Display Name/);
  return { router, ...page, again: () => page.rerender(<RouterProvider router={router} />) };
};
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const saveButton = () => screen.getByRole("button", { name: /^(Save Profile|No changes to save)$/ });
const lastToast = () => toast.mock.calls[toast.mock.calls.length - 1][0];

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Object.assign(db, { row: { ...complete }, saves: [], error: null });
  auth.user = { id: "ana-1" };
  toast.mockClear();
});

describe("what Discover needs (B1, B3, P7)", () => {
  it("lists what's missing, also after saving", async () => {
    db.row = { ...complete, avatar_url: null, role: null, company: " " };
    await open();
    expect(screen.getByText("Still needed: a headshot, your role and your company.")).toBeInTheDocument();
    type(/Role/, "PM");
    expect(screen.getByText("Still needed: a headshot and your company.")).toBeInTheDocument();
    fireEvent.click(saveButton());
    await waitFor(() => expect(lastToast()).toEqual({
      title: "Profile saved, but not in Discover yet",
      description: "Add a headshot and your company so other people can see you there.",
    }));
  });

  it("asks to save once everything is filled in, then disappears", async () => {
    db.row = { ...complete, company: null };
    await open();
    type(/Company/, "Acme");
    expect(screen.getByText(/Save it to finish/)).toBeInTheDocument();
    fireEvent.click(saveButton());
    await waitFor(() => expect(lastToast().title).toMatch(/^Profile updated/));
    expect(screen.queryByText(/can't see you in Discover/)).toBeNull();
  });
});

it.each(["", "   ", "\u200b"])("a blank name (%j) isn't saved (N4)", async (name) => {
  await open();
  type(/Display Name/, name);
  fireEvent.click(saveButton());
  expect(lastToast().title).toBe("Add your name");
  expect(db.saves).toEqual([]);
});

it("shows a photo uploaded from the phone app (P6)", async () => {
  await open();
  expect(screen.getByAltText("Avatar")).toHaveAttribute("src", "https://files.test/ana-1/avatar.jpg");
});

describe("offline (R1)", () => {
  it("a failed save gives a plain message and keeps the text", async () => {
    await open();
    type(/Bio/, "Hello");
    db.error = { message: "TypeError: Failed to fetch" };
    fireEvent.click(saveButton());
    await waitFor(() => expect(lastToast().description).toMatch(/^You're offline or the connection dropped/));
    expect(screen.getByLabelText(/Bio/)).toHaveValue("Hello");
    expect(saveButton()).toBeEnabled();
  });

  it("a refusal by the database is shown as it is", async () => {
    await open();
    type(/Display Name/, "Admin");
    db.error = { message: "That name looks like a FlyBye staff account. Use your own name." };
    fireEvent.click(saveButton());
    await waitFor(() => expect(lastToast().description).toMatch(/staff account/));
  });

  it("a profile that can't be loaded isn't shown as an empty form", async () => {
    db.row = null;
    render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <Profile /> }])} />);
    await screen.findByText(/Couldn't load your profile/);
    expect(screen.queryByLabelText(/Display Name/)).toBeNull();
    db.row = { ...complete };
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByLabelText(/Display Name/)).toHaveValue("Ana");
  });
});

it("saves only when something changed (V4)", async () => {
  await open();
  expect(saveButton()).toBeDisabled();
  type(/Role/, "CTO");
  expect(saveButton()).toBeEnabled();
  type(/Role/, "PM ");
  expect(saveButton()).toBeDisabled();
  type(/Role/, "CTO");
  fireEvent.click(saveButton());
  await waitFor(() => expect(saveButton()).toBeDisabled());
  expect(db.saves).toHaveLength(1);
});

describe("leaving with unsaved changes (V3)", () => {
  const leaveQuestion = () => screen.queryByText("Leave without saving?");
  const unloadStopped = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

  it("asks first; staying keeps the text, leaving goes on", async () => {
    await open();
    type(/Bio/, "Hello");
    expect(unloadStopped()).toBe(true);
    fireEvent.click(screen.getByText("Discover"));
    await waitFor(() => expect(leaveQuestion()).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(leaveQuestion()).toBeNull());
    expect(screen.getByLabelText(/Bio/)).toHaveValue("Hello");

    fireEvent.click(screen.getByText("Discover"));
    fireEvent.click(await screen.findByRole("button", { name: "Leave without saving" }));
    expect(await screen.findByText("another page")).toBeInTheDocument();
  });

  it("the Back button asks too", async () => {
    const { router } = await open();
    type(/Bio/, "Hello");
    await act(() => router.navigate(-1));
    expect(leaveQuestion()).toBeInTheDocument();
  });

  it("doesn't ask without changes, or once saved", async () => {
    await open();
    expect(unloadStopped()).toBe(false);
    type(/Bio/, "Hello");
    fireEvent.click(saveButton());
    await waitFor(() => expect(saveButton()).toBeDisabled());
    expect(unloadStopped()).toBe(false);
    fireEvent.click(screen.getByText("Discover"));
    expect(await screen.findByText("another page")).toBeInTheDocument();
  });

  it("signing out isn't held back", async () => {
    const { again } = await open();
    type(/Bio/, "Hello");
    auth.user = null;
    again();
    // The router keeps its element, so make the page render again.
    type(/Bio/, "Hello!");
    expect(await screen.findByText("another page")).toBeInTheDocument();
  });

  it("typed text survives the session being renewed", async () => {
    await open();
    type(/Bio/, "Hello");
    auth.user = { id: "ana-1" };
    type(/Role/, "CTO");
    await act(async () => {});
    expect(screen.getByLabelText(/Bio/)).toHaveValue("Hello");
  });
});
