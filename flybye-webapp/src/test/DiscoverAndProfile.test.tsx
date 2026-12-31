import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { state } = vi.hoisted(() => ({
  state: { profile: {} as Record<string, unknown>, travelers: [] as Record<string, unknown>[], saved: [] as Record<string, unknown>[] },
}));
vi.mock("@/integrations/supabase/client", () => {
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => ({ data: state.profile, error: null }),
  };
  const update = (row: Record<string, unknown>) => ({
    eq: async () => { state.saved.push(row); return { error: null }; },
  });
  const storage = {
    from: (bucket: string) => ({ getPublicUrl: (path: string) => ({ data: { publicUrl: `https://files.test/${bucket}/${path}` } }) }),
  };
  return { supabase: { from: () => ({ ...query, update }), rpc: async () => ({ data: state.travelers, error: null }), storage } };
});
const user = { id: "ana-1" };
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user, loading: false, signOut: vi.fn() }) }));
vi.mock("@/hooks/useVerificationStatus", () => ({ useVerificationStatus: () => ({ verified: false }) }));
vi.mock("@/lib/offlineCache", () => ({ cacheTravelers: vi.fn(), getCachedTravelers: async () => [] }));
vi.mock("@/components/Navbar", () => ({ default: () => null }));
vi.mock("@/components/TerminalMap", () => ({ default: () => null }));
vi.mock("@/components/VerificationStatusCard", () => ({ default: () => null }));

import Discover from "@/pages/Discover";
import Profile from "@/pages/Profile";

const ben = {
  id: "ben-1", display_name: "Ben", avatar_url: null, bio: null, role: "PM", company: null,
  industry: null, intent: null, current_airport: "JFK", verified: true,
};

describe("Discover", () => {
  beforeEach(() => {
    state.profile = { current_airport: "JFK", present_until: null, home_airport: "LHR" };
  });

  it("the banner counts the people actually listed", async () => {
    state.travelers = [ben];
    render(<MemoryRouter><Discover /></MemoryRouter>);
    expect(await screen.findByText("1 professional at JFK")).toBeInTheDocument();
    expect(screen.getByText("1 verified professional at your terminal")).toBeInTheDocument();
  });

  it("shows photos from both apps, and says what your own profile still needs", async () => {
    state.profile = { ...state.profile, display_name: "Ana", avatar_url: " ", role: "PM", company: null };
    state.travelers = [
      { ...ben, avatar_url: "ben-1/avatar.jpg" },
      { ...ben, id: "cat-1", display_name: "Cat", avatar_url: "https://x.test/cat.jpg" },
    ];
    render(<MemoryRouter><Discover /></MemoryRouter>);
    expect(await screen.findByAltText("Ben")).toHaveAttribute("src", "https://files.test/avatars/ben-1/avatar.jpg");
    expect(screen.getByAltText("Cat")).toHaveAttribute("src", "https://x.test/cat.jpg");
    expect(screen.getByText("Add a headshot and your company.")).toBeInTheDocument();

    fireEvent.error(screen.getByAltText("Ben")); // the file is gone
    expect(screen.getByAltText("Ben").getAttribute("src")).toMatch(/default-avatar/);
  });

  it("says nothing about your profile when it's complete", async () => {
    state.profile = { ...state.profile, display_name: "Ana", avatar_url: "a.jpg", role: "PM", company: "Acme" };
    state.travelers = [ben];
    render(<MemoryRouter><Discover /></MemoryRouter>);
    await screen.findByText("1 professional at JFK");
    expect(screen.queryByText(/can't see you here/)).toBeNull();
  });

  it("shows no banner when nobody is there", async () => {
    state.travelers = [];
    render(<MemoryRouter><Discover /></MemoryRouter>);
    await screen.findByText(/No verified professionals/);
    expect(screen.queryByText(/at JFK/)).toBeNull();
  });
});

it("Profile links to help, privacy and terms", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  state.profile = { display_name: "Ana" };
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <Profile /> }])} />);
  const links = within(await screen.findByRole("navigation", { name: "Help and legal" })).getAllByRole("link");
  expect(links.map((l) => l.getAttribute("href"))).toEqual(["/support", "/privacy", "/terms"]);
});

it("Profile stops a bad LinkedIn link and saves a good one as https", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  state.profile = { display_name: "Ana" };
  state.saved = [];
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element: <Profile /> }])} />);
  const field = await screen.findByLabelText(/LinkedIn URL/);
  const save = screen.getByRole("button", { name: /save/i });
  expect(save).toBeDisabled(); // nothing to save yet

  fireEvent.change(field, { target: { value: "javascript:alert(1)" } });
  fireEvent.click(save);
  expect(state.saved).toEqual([]);

  fireEvent.change(field, { target: { value: "linkedin.com/in/ana" } });
  fireEvent.click(save);
  await waitFor(() => expect(state.saved).toHaveLength(1));
  expect(state.saved[0].linkedin_url).toBe("https://linkedin.com/in/ana");
  await waitFor(() => expect(field).toHaveValue("https://linkedin.com/in/ana"));
});
