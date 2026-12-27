import { useState, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";

/** Where Discover places the user right now, or their home airport if nowhere. */
export function useMyAirport(): string | null {
  const { user } = useAuth();
  const [airport, setAirport] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    let active = true;
    supabase
      .from("profiles")
      .select("current_airport, present_until, home_airport")
      .eq("id", user.id)
      .maybeSingle()
      .then(({ data }) => {
        if (!active || !data) return;
        const here = !data.present_until || new Date(data.present_until) > new Date();
        setAirport((here && data.current_airport) || data.home_airport);
      });
    return () => {
      active = false;
    };
  }, [user]);

  return airport;
}
