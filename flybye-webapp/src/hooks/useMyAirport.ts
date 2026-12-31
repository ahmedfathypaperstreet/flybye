import { useState, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";

/**
 * Where Discover places the user right now. If nowhere: their home airport, or
 * null without `orHome`.
 */
export function useMyAirport({ orHome = true } = {}): string | null {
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
        setAirport((here && data.current_airport) || (orHome ? data.home_airport : null));
      });
    return () => {
      active = false;
    };
  }, [user, orHome]);

  return airport;
}
