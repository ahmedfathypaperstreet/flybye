import { useState, useEffect, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import defaultAvatar from "@/assets/default-avatar.png";
import { cacheTravelers, getCachedTravelers } from "@/lib/offlineCache";
import { avatarSrc } from "@/lib/avatar";
import type { Database } from "@/integrations/supabase/types";

type ProfileRow = Database["public"]["Functions"]["discover_at_airport"]["Returns"][number];

export interface DiscoverProfile {
  id: string;
  name: string;
  photo: string;
  role: string | null;
  company: string | null;
  industry: string | null;
  intent: ProfileRow["intent"];
  verified: boolean;
  bio: string;
  airport: string | null;
}

function mapProfile(p: ProfileRow): DiscoverProfile {
  return {
    id: p.id,
    name: p.display_name || "Professional",
    photo: avatarSrc(p.avatar_url) ?? defaultAvatar,
    role: p.role ?? null,
    company: p.company ?? null,
    industry: p.industry ?? null,
    intent: p.intent ?? null,
    verified: p.verified,
    bio: p.bio ?? "",
    airport: p.current_airport,
  };
}

export function useTravelers() {
  const { user } = useAuth();
  // Not the user object: it's replaced whenever the tab regains focus, and
  // reloading the cards then would close an open report form.
  const userId = user?.id;
  const [travelers, setTravelers] = useState<DiscoverProfile[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchTravelers = useCallback(async () => {
    if (!userId) return;
    setLoading(true);

    // Offline: hydrate from IndexedDB and bail
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      const cached = await getCachedTravelers<DiscoverProfile>();
      setTravelers(cached);
      setLoading(false);
      return;
    }

    // Verified professionals at MY current airport, right now.
    const { data, error } = await supabase.rpc("discover_at_airport");

    if (error) {
      console.error("Error fetching travelers:", error);
      setLoading(false);
      return;
    }

    const mapped = (data ?? []).map(mapProfile);
    setTravelers(mapped);
    cacheTravelers(mapped);
    setLoading(false);
  }, [userId]);

  useEffect(() => {
    fetchTravelers();
  }, [fetchTravelers]);

  /** Take someone off the list right away, e.g. after blocking them. */
  const remove = (id: string) => {
    const rest = travelers.filter((t) => t.id !== id);
    setTravelers(rest);
    cacheTravelers(rest);
  };

  return {
    travelers,
    loading,
    refresh: fetchTravelers,
    remove,
  };
}
