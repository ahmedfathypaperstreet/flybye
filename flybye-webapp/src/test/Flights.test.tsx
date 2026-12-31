import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const { db, toast, auth } = vi.hoisted(() => ({
  db: {
    flights: [] as Row[], saved: [] as [string, Row | string][], error: null as { message: string } | null,
    airportsDown: false,
  },
  toast: vi.fn(),
  auth: { user: { id: "ana-1" } },
}));

const AIRPORTS: Row[] = [
  { iata_code: "JFK", name: "John F. Kennedy International", city: "New York", country: "US", timezone: "America/New_York" },
  { iata_code: "LHR", name: "Heathrow", city: "London", country: "GB", timezone: "Europe/London" },
  { iata_code: "HND", name: "Haneda", city: "Tokyo", country: "JP", timezone: "Asia/Tokyo" },
];

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: async (_: string, { q }: { q: string }) => db.airportsDown
      ? { data: null, error: { message: "down" } }
      : {
        data: AIRPORTS.filter((a) => [a.iata_code, a.city, a.name].some((v) => String(v).toLowerCase().startsWith(q.toLowerCase()))),
        error: null,
      },
    from: (table: string) => table === "airports"
      ? {
        select: () => ({
          in: async (_: string, codes: string[]) => db.airportsDown
            ? { data: null, error: { message: "down" } }
            : { data: AIRPORTS.filter((a) => codes.includes(a.iata_code as string)), error: null },
        }),
      }
      : {
        select: () => ({ eq: () => ({ order: async () => ({ data: db.flights, error: null }) }) }),
        insert: (row: Row) => ({ select: async () => { db.saved.push(["insert", row]); return { data: [{ id: "new" }], error: db.error }; } }),
        update: (row: Row) => ({ eq: () => ({ select: async () => { db.saved.push(["update", row]); return { data: [{ id: "f1" }], error: db.error }; } }) }),
        delete: () => ({ eq: async (_: string, id: string) => { db.saved.push(["delete", id]); return { error: db.error }; } }),
      },
  },
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: auth.user, loading: false }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/components/Navbar", () => ({ default: () => null }));

import Flights from "@/pages/Flights";

const saved: Row = {
  id: "f1", user_id: "ana-1", flight_number: "BA178", departure_airport: "JFK", arrival_airport: "LHR",
  departure_time: "2099-01-03T04:29:00+00:00", arrival_time: "2099-01-03T11:00:00+00:00",
  layover_airport: null, layover_duration_minutes: null,
};
const page = (
  <MemoryRouter initialEntries={["/flights"]}>
    <Routes><Route path="/flights" element={<Flights />} /><Route path="/discover" element={<p>Discover page</p>} /></Routes>
  </MemoryRouter>
);
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const problem = () => waitFor(() => {
  expect(toast).toHaveBeenCalled();
  return toast.mock.lastCall![0].description as string;
});

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  Object.assign(db, { flights: [], saved: [], error: null, airportsDown: false });
  auth.user = { id: "ana-1" };
  toast.mockClear();
});

describe("adding a flight", () => {
  const open = async () => {
    render(page);
    await screen.findByText("No upcoming flight");
    press("Add");
  };
  const fill = () => {
    type(/^From/, "jfk");
    type(/^To/, "HND");
    type(/^Departure/, "2099-01-02T23:29");
    type(/^Arrival/, "2099-01-04T04:00");
  };

  it("saves the times as each airport's local time, then opens Discover", async () => {
    await open();
    fill();
    press("Add Flight");
    expect(await screen.findByText("Discover page")).toBeInTheDocument();
    expect(db.saved).toEqual([["insert", {
      user_id: "ana-1", flight_number: null, departure_airport: "JFK", arrival_airport: "HND",
      departure_time: "2099-01-03T04:29:00.000Z", arrival_time: "2099-01-03T19:00:00.000Z",
      layover_airport: null, layover_duration_minutes: null,
    }]]);
  });

  it("finds an airport by city and says whose time it is", async () => {
    await open();
    type(/^From/, "lond");
    fireEvent.click(await screen.findByRole("option", { name: /LHR/ }));
    expect(screen.getByLabelText(/^From/)).toHaveValue("LHR");
    expect(screen.getByText("Local time in London")).toBeInTheDocument();
  });

  it("the list works with the keyboard, and Enter doesn't save", async () => {
    await open();
    type(/^From/, "to");
    await screen.findByRole("option", { name: /HND/ });
    fireEvent.keyDown(screen.getByLabelText(/^From/), { key: "Enter" });
    expect(screen.getByLabelText(/^From/)).toHaveValue("HND");
    expect(db.saved).toEqual([]);
  });

  it("refuses an unknown airport", async () => {
    await open();
    fill();
    type(/^From/, "SSS221");
    press("Add Flight");
    expect(await problem()).toMatch(/"SSS221" isn't an airport/);
    expect(db.saved).toEqual([]);
  });

  it("doesn't call an airport unknown when it can't check", async () => {
    await open();
    fill();
    db.airportsDown = true;
    press("Add Flight");
    expect(await problem()).toMatch(/Check your connection/);
  });

  it("asks for the layover airport, and refuses a layover longer than the trip", async () => {
    await open();
    fill();
    fireEvent.click(screen.getByRole("switch"));
    press("Add Flight");
    expect(await problem()).toMatch(/Add the layover airport/);
    toast.mockClear();
    type(/^Layover Airport/, "LHR");
    type(/^Duration/, "1400");
    press("Add Flight");
    expect(await problem()).toMatch(/longer than the whole trip/);
    expect(db.saved).toEqual([]);
  });

  it.each(["0", "-30"])("sends a layover of %s to be refused, not dropped", async (minutes) => {
    await open();
    fill();
    fireEvent.click(screen.getByRole("switch"));
    type(/^Layover Airport/, "LHR");
    type(/^Duration/, minutes);
    db.error = { message: "A layover has to be between 15 minutes and 24 hours (1440 minutes)." };
    press("Add Flight");
    expect(await problem()).toBe(db.error.message);
    expect((db.saved[0][1] as Row).layover_duration_minutes).toBe(Number(minutes));
    expect(screen.queryByText("Discover page")).toBeNull();
  });
});

describe("a saved flight", () => {
  beforeEach(() => { db.flights = [saved]; });

  it("shows each airport's time with its zone", async () => {
    render(page);
    expect(await screen.findByText("Jan 2, 2099 · 23:29 EST")).toBeInTheDocument();
    expect(screen.getByText("Jan 3, 2099 · 11:00 GMT")).toBeInTheDocument();
  });

  it("opens filled in, and saves over itself", async () => {
    render(page);
    await screen.findByText("BA178");
    press("Edit flight");
    expect(screen.getByLabelText(/^From/)).toHaveValue("JFK");
    expect(screen.getByLabelText(/^To/)).toHaveValue("LHR");
    expect(screen.getByLabelText(/^Departure/)).toHaveValue("2099-01-02T23:29");
    expect(screen.getByLabelText(/^Arrival/)).toHaveValue("2099-01-03T11:00");
    type(/^Flight Number/, "BA180");
    press("Save Changes");
    await screen.findByText("Discover page");
    const { id: _id, user_id: _user, ...rest } = saved;
    expect(db.saved).toEqual([["update", {
      ...rest, flight_number: "BA180",
      departure_time: "2099-01-03T04:29:00.000Z", arrival_time: "2099-01-03T11:00:00.000Z",
    }]]);
  });

  it("says that adding another replaces it", async () => {
    render(page);
    await screen.findByText("BA178");
    press("Add");
    expect(screen.getByText(/Saving this one replaces JFK → LHR/)).toBeInTheDocument();
  });

  it("is deleted only after confirming", async () => {
    render(page);
    await screen.findByText("BA178");
    press("Delete flight");
    press("Keep it");
    expect(db.saved).toEqual([]);
    press("Delete flight");
    press("Delete");
    await waitFor(() => expect(db.saved).toEqual([["delete", "f1"]]));
    expect(await screen.findByText("No upcoming flight")).toBeInTheDocument();
  });

  it("isn't listed as upcoming once it has landed, and can't be edited", async () => {
    db.flights = [{ ...saved, departure_time: "2020-01-01T00:00:00Z", arrival_time: "2020-01-01T06:00:00Z" }];
    render(page);
    expect(await screen.findByText("No upcoming flight")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Past" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit flight" })).toBeNull();
  });

  it("a half-filled form survives the tab regaining focus", async () => {
    const view = render(page);
    await screen.findByText("BA178");
    press("Add");
    type(/^Flight Number/, "AA1");
    auth.user = { id: "ana-1" };
    view.rerender(page);
    expect(screen.getByLabelText(/^Flight Number/)).toHaveValue("AA1");
  });
});
