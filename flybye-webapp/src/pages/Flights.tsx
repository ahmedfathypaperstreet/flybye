import { useCallback, useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useNavigate } from "react-router-dom";
import { Plane, Plus, Trash2, Loader2, MapPin, Pencil } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import FlightForm from "@/components/FlightForm";
import Navbar from "@/components/Navbar";
import { useToast } from "@/hooks/use-toast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { getAirports, type Airport } from "@/lib/airports";
import { errorText } from "@/lib/errors";
import { formatAt, zoneOf } from "@/lib/flightTime";
import type { Tables } from "@/integrations/supabase/types";

type Flight = Tables<"flights">;

const hasLanded = (flight: Flight) => new Date(flight.arrival_time) <= new Date();

const Flights = () => {
  const { user, loading: authLoading } = useAuth();
  // Not the user object: it's replaced whenever the tab regains focus, and
  // reloading then would close a half-filled form.
  const userId = user?.id;
  const navigate = useNavigate();
  const { toast } = useToast();

  const [flights, setFlights] = useState<Flight[]>([]);
  const [airports, setAirports] = useState<Record<string, Airport>>({});
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<Flight | "new" | null>(null);
  const [deleting, setDeleting] = useState<Flight | null>(null);

  useEffect(() => {
    if (!authLoading && !userId) navigate("/login");
  }, [authLoading, userId, navigate]);

  const fetchFlights = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    setFailed(false);
    try {
      const { data, error } = await supabase
        .from("flights")
        .select("*")
        .eq("user_id", userId)
        .order("departure_time", { ascending: true });
      if (error) throw error;
      const codes = data.flatMap((f) => [f.departure_airport, f.layover_airport, f.arrival_airport]);
      // Needed for the times: without them they'd be in the wrong time zone.
      setAirports(codes.length ? await getAirports([...new Set(codes.filter((c) => c !== null))]) : {});
      setFlights(data);
    } catch (error) {
      console.error("Error fetching flights:", error);
      setFailed(true);
    }
    setLoading(false);
  }, [userId]);

  useEffect(() => {
    fetchFlights();
  }, [fetchFlights]);

  const handleSaved = (departs: Date, hasLayover: boolean) => {
    toast({
      title: editing === "new" ? "Flight added ✈️" : "Flight updated ✈️",
      description: !hasLayover && departs <= new Date()
        ? "It has already departed, so you aren't listed in Discover."
        : undefined,
    });
    navigate("/discover");
  };

  const handleDelete = async (flight: Flight) => {
    const { error } = await supabase.from("flights").delete().eq("id", flight.id);
    if (error) {
      toast({ title: "Error deleting flight", description: errorText(error), variant: "destructive" });
      return;
    }
    toast({ title: "Flight deleted" });
    setFlights((prev) => prev.filter((f) => f.id !== flight.id));
    setEditing(null);
  };

  if (authLoading || loading) {
    return (
      <div className="min-h-screen bg-background">
        <Navbar />
        <div className="flex items-center justify-center min-h-screen">
          <Loader2 className="w-8 h-8 animate-spin text-primary" />
        </div>
      </div>
    );
  }

  const upcoming = flights.filter((f) => !hasLanded(f));
  const past = flights.filter(hasLanded);

  const card = (flight: Flight) => (
    <div key={flight.id} className={`glass-card p-4 ${hasLanded(flight) ? "opacity-60" : ""}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="airport-tag text-xs">
              <MapPin className="w-3 h-3" />
              {flight.departure_airport}
            </span>
            <Plane className="w-3.5 h-3.5 text-primary" />
            {flight.layover_airport && (
              <>
                <span className="text-xs px-2 py-1 rounded-lg bg-primary/10 text-primary border border-primary/20">
                  {flight.layover_airport}
                </span>
                <Plane className="w-3.5 h-3.5 text-primary" />
              </>
            )}
            <span className="airport-tag text-xs">
              <MapPin className="w-3 h-3" />
              {flight.arrival_airport}
            </span>
            {flight.flight_number && (
              <span className="text-xs font-medium text-foreground">{flight.flight_number}</span>
            )}
          </div>

          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            <dt className="text-muted-foreground">Departs</dt>
            <dd>{formatAt(flight.departure_time, zoneOf(airports[flight.departure_airport]))}</dd>
            <dt className="text-muted-foreground">Arrives</dt>
            <dd>{formatAt(flight.arrival_time, zoneOf(airports[flight.arrival_airport]))}</dd>
          </dl>
          <p className="text-[11px] text-muted-foreground">Times are local to each airport.</p>

          {flight.layover_airport && flight.layover_duration_minutes && (
            <p className="text-xs text-accent">
              ⏱ {Math.floor(flight.layover_duration_minutes / 60)}h{flight.layover_duration_minutes % 60 > 0 ? ` ${flight.layover_duration_minutes % 60}m` : ""} layover at {flight.layover_airport}
            </p>
          )}
        </div>

        <div className="flex shrink-0">
          {!hasLanded(flight) && (
            <Button
              variant="ghost"
              size="icon"
              aria-label="Edit flight"
              onClick={() => setEditing(flight)}
              className="text-muted-foreground hover:text-primary"
            >
              <Pencil className="w-4 h-4" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            aria-label="Delete flight"
            onClick={() => setDeleting(flight)}
            className="text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="w-4 h-4" />
          </Button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-background">
      <Navbar />

      <div className="pt-24 pb-12 px-4 max-w-lg mx-auto">
        <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-3xl font-display font-bold">My Flight</h1>
              <p className="text-sm text-muted-foreground mt-1">Your upcoming itinerary</p>
            </div>
            {!failed && (
              <Button
                onClick={() => setEditing(editing ? null : "new")}
                variant={editing ? "outline" : "default"}
                className="gap-1.5"
              >
                {editing ? "Cancel" : <><Plus className="w-4 h-4" /> Add</>}
              </Button>
            )}
          </div>

          <AnimatePresence>
            {editing && userId && (
              <motion.div
                key={editing === "new" ? "new" : editing.id}
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                className="overflow-hidden"
              >
                <FlightForm
                  userId={userId}
                  flight={editing === "new" ? null : editing}
                  airports={airports}
                  replaces={upcoming[0] ?? null}
                  onSaved={handleSaved}
                />
              </motion.div>
            )}
          </AnimatePresence>

          {failed ? (
            <div className="glass-card p-10 text-center space-y-4">
              <p className="text-sm text-muted-foreground">Couldn't load your flight. Check your connection.</p>
              <Button onClick={fetchFlights}>Try again</Button>
            </div>
          ) : upcoming.length > 0 ? (
            <div className="space-y-3">{upcoming.map(card)}</div>
          ) : (
            <div className="glass-card p-10 text-center">
              <Plane className="w-12 h-12 text-muted-foreground mx-auto mb-3" />
              <h3 className="font-display font-semibold text-lg mb-1">No upcoming flight</h3>
              <p className="text-sm text-muted-foreground">Add your flight to connect with travelers at your airport.</p>
            </div>
          )}

          {!failed && past.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-sm font-display font-semibold text-muted-foreground">Past</h2>
              {past.map(card)}
            </section>
          )}
        </motion.div>
      </div>

      <AlertDialog open={!!deleting} onOpenChange={(open) => !open && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this flight?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleting && `${deleting.departure_airport} → ${deleting.arrival_airport} will be removed`}
              {deleting && !hasLanded(deleting) && ", and you'll no longer be listed in Discover"}. This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleting && handleDelete(deleting)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default Flights;
