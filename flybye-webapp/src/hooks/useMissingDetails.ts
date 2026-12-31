import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { missingForDiscover } from "@/lib/profile";

/** What the user still has to add before Discover lists them. Empty until known. */
export function useMissingDetails(): string[] {
  const userId = useAuth().user?.id;
  const [missing, setMissing] = useState<string[]>([]);

  useEffect(() => {
    if (!userId) return;
    let active = true;
    supabase
      .from("profiles")
      .select("display_name, avatar_url, role, company")
      .eq("id", userId)
      .maybeSingle()
      .then(({ data }) => {
        if (active && data) setMissing(missingForDiscover(data));
      });
    return () => {
      active = false;
    };
  }, [userId]);

  return missing;
}
