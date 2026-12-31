import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Loader2, Plane } from "lucide-react";
import AirportInput from "@/components/AirportInput";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { NO_AIRPORT, resolveAirport, type Airport, type AirportField } from "@/lib/airports";
import { errorText } from "@/lib/errors";
import { fromWallTime, toWallTime, zoneOf } from "@/lib/flightTime";

type Flight = Tables<"flights">;

interface Props {
  userId: string;
  /** The saved flight to change, or null to add one. */
  flight: Flight | null;
  /** Known airports by code, for filling in the saved flight. */
  airports: Record<string, Airport>;
  /** The flight that adding a new one replaces. */
  replaces: Flight | null;
  onSaved: (departureTime: Date, hasLayover: boolean) => void;
}

const FlightForm = ({ userId, flight, airports, replaces, onSaved }: Props) => {
  const { toast } = useToast();
  const saved = (code: string | null | undefined): AirportField =>
    code ? { text: code, airport: airports[code] ?? null } : NO_AIRPORT;

  const [flightNumber, setFlightNumber] = useState(flight?.flight_number ?? "");
  const [from, setFrom] = useState(saved(flight?.departure_airport));
  const [to, setTo] = useState(saved(flight?.arrival_airport));
  const [departure, setDeparture] = useState(
    flight ? toWallTime(flight.departure_time, zoneOf(airports[flight.departure_airport])) : "");
  const [arrival, setArrival] = useState(
    flight ? toWallTime(flight.arrival_time, zoneOf(airports[flight.arrival_airport])) : "");
  const [hasLayover, setHasLayover] = useState(!!flight?.layover_airport);
  const [layover, setLayover] = useState(saved(flight?.layover_airport));
  const [layoverMinutes, setLayoverMinutes] = useState(flight?.layover_duration_minutes?.toString() ?? "");
  const [saving, setSaving] = useState(false);

  /** Saves, or returns what's wrong. The database checks everything else. */
  const save = async (): Promise<string | null> => {
    if (!from.text.trim() || !to.text.trim() || !departure || !arrival) {
      return "Fill in From, To, Departure and Arrival.";
    }
    if (hasLayover && !layover.text.trim()) return "Add the layover airport, or switch the layover off.";

    let found: (Airport | null)[];
    try {
      found = await Promise.all([from, to, hasLayover ? layover : NO_AIRPORT].map(resolveAirport));
    } catch {
      return "Couldn't check the airports. Check your connection and try again.";
    }
    const [fromAirport, toAirport, layoverAirport] = found;
    if (!fromAirport) return `"${from.text.trim()}" isn't an airport we know. Pick From from the list.`;
    if (!toAirport) return `"${to.text.trim()}" isn't an airport we know. Pick To from the list.`;
    if (hasLayover && !layoverAirport) {
      return `"${layover.text.trim()}" isn't an airport we know. Pick the layover from the list.`;
    }

    const departs = fromWallTime(departure, zoneOf(fromAirport));
    const arrives = fromWallTime(arrival, zoneOf(toAirport));
    const minutes = hasLayover && layoverMinutes ? Math.round(Number(layoverMinutes)) : null;
    const tripMinutes = (arrives.getTime() - departs.getTime()) / 60_000;
    if (minutes !== null && tripMinutes > 0 && minutes >= tripMinutes) {
      return "The layover is longer than the whole trip. Check the times.";
    }

    const row = {
      flight_number: flightNumber.trim() || null,
      departure_airport: fromAirport.iata_code,
      arrival_airport: toAirport.iata_code,
      departure_time: departs.toISOString(),
      arrival_time: arrives.toISOString(),
      layover_airport: layoverAirport?.iata_code ?? null,
      layover_duration_minutes: minutes,
    };
    // Adding a flight replaces the old one and updates Discover, in the database.
    const { data, error } = flight
      ? await supabase.from("flights").update(row).eq("id", flight.id).select("id")
      : await supabase.from("flights").insert({ ...row, user_id: userId }).select("id");
    if (error) return errorText(error);
    if (!data?.length) return "This flight was replaced or deleted somewhere else. Reload the page.";
    onSaved(departs, !!layoverAirport);
    return null;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    const problem = await save();
    setSaving(false);
    if (problem) toast({ title: "Couldn't save this flight", description: problem, variant: "destructive" });
  };

  const localTime = (field: AirportField, which: string) =>
    field.airport ? `Local time in ${field.airport.city}` : `Local time at the ${which} airport`;

  return (
    <form onSubmit={handleSubmit} noValidate className="glass-card p-6 space-y-4">
      {!flight && replaces && (
        <p className="text-sm text-muted-foreground">
          You can have one flight at a time. Saving this one replaces {replaces.departure_airport} → {replaces.arrival_airport}.
        </p>
      )}
      <div className="space-y-2">
        <Label htmlFor="flightNumber" className="text-sm font-medium">Flight Number (optional)</Label>
        <Input
          id="flightNumber"
          placeholder="e.g. AA 1234"
          value={flightNumber}
          onChange={(e) => setFlightNumber(e.target.value)}
          maxLength={10}
          className="bg-secondary border-border uppercase"
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-2 min-w-0">
          <Label htmlFor="from" className="text-sm font-medium">From *</Label>
          <AirportInput id="from" value={from} onChange={setFrom} placeholder="City or code" />
        </div>
        <div className="space-y-2 min-w-0">
          <Label htmlFor="to" className="text-sm font-medium">To *</Label>
          <AirportInput id="to" value={to} onChange={setTo} placeholder="City or code" />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-2 min-w-0">
          <Label htmlFor="departure" className="text-sm font-medium">Departure *</Label>
          <Input
            id="departure"
            type="datetime-local"
            value={departure}
            onChange={(e) => setDeparture(e.target.value)}
            aria-describedby="departure-zone"
            className="bg-secondary border-border"
          />
          <p id="departure-zone" className="text-xs text-muted-foreground">{localTime(from, "departure")}</p>
        </div>
        <div className="space-y-2 min-w-0">
          <Label htmlFor="arrival" className="text-sm font-medium">Arrival *</Label>
          <Input
            id="arrival"
            type="datetime-local"
            value={arrival}
            onChange={(e) => setArrival(e.target.value)}
            aria-describedby="arrival-zone"
            className="bg-secondary border-border"
          />
          <p id="arrival-zone" className="text-xs text-muted-foreground">{localTime(to, "arrival")}</p>
        </div>
      </div>

      <div className="flex items-center justify-between py-2">
        <Label htmlFor="hasLayover" className="text-sm font-medium">Has a layover?</Label>
        <Switch id="hasLayover" checked={hasLayover} onCheckedChange={setHasLayover} />
      </div>

      <AnimatePresence initial={false}>
        {hasLayover && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            className="grid grid-cols-2 gap-3 overflow-hidden"
          >
            <div className="space-y-2 min-w-0">
              <Label htmlFor="layover" className="text-sm font-medium">Layover Airport *</Label>
              <AirportInput id="layover" value={layover} onChange={setLayover} placeholder="City or code" />
            </div>
            <div className="space-y-2 min-w-0">
              <Label htmlFor="layoverMinutes" className="text-sm font-medium">Duration (min)</Label>
              <Input
                id="layoverMinutes"
                type="number"
                placeholder="180"
                value={layoverMinutes}
                onChange={(e) => setLayoverMinutes(e.target.value)}
                min={15}
                max={1440}
                className="bg-secondary border-border"
              />
              <p className="text-xs text-muted-foreground">15 to 1440</p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <Button type="submit" disabled={saving} className="w-full gap-2">
        {saving ? (
          <Loader2 className="w-4 h-4 animate-spin" />
        ) : (
          <><Plane className="w-4 h-4" /> {flight ? "Save Changes" : "Add Flight"}</>
        )}
      </Button>
    </form>
  );
};

export default FlightForm;
