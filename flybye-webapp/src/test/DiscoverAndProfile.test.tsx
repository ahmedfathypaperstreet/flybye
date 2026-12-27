import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { state } = vi.hoisted(() => ({
  state: { profile: {} as Record<string, unknown>, travelers: [] as Record<string, unknown>[] },
}));
vi.mock("@/integrations/supabase/client", () => {
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => ({ data: state.profile, error: null }),
  };
  return { supabase: { from: () => query, rpc: async () => ({ data: state.travelers, error: null }) } };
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
  render(<MemoryRouter><Profile /></MemoryRouter>);
  const links = within(await screen.findByRole("navigation", { name: "Help and legal" })).getAllByRole("link");
  expect(links.map((l) => l.getAttribute("href"))).toEqual(["/support", "/privacy", "/terms"]);
});
