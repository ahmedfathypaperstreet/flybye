import { supabase } from "@/integrations/supabase/client";

let sharingUser: string | null = null;
let accessToken: string | undefined;
let stopping: Promise<void> = Promise.resolve();
let listening = false;

const onHide = () => {
  if (document.visibilityState === "hidden") stopSharing();
};

/** From now on, sharing stops as soon as the app is hidden or closed, on any page. */
export function stopSharingOnHide(userId: string) {
  sharingUser = userId;
  if (!listening) {
    listening = true;
    // Kept at hand: there's no time to ask for the session while closing.
    supabase.auth.onAuthStateChange((_event, session) => {
      accessToken = session?.access_token;
    });
    document.addEventListener("visibilitychange", onHide);
  }
  onHide(); // the app may have been hidden while sharing was being switched on
}

/**
 * Switches sharing off if it's on, and waits for a stop already under way.
 * Uses fetch with `keepalive` because the browser drops normal requests, and
 * so supabase-js ones, when the page closes.
 */
export function stopSharing(): Promise<void> {
  if (!sharingUser) return stopping;
  const userId = sharingUser;
  sharingUser = null;
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  stopping = fetch(
    `${import.meta.env.VITE_SUPABASE_URL}/rest/v1/location_shares?user_id=eq.${userId}`,
    {
      method: "PATCH",
      keepalive: true,
      headers: {
        apikey: key,
        Authorization: `Bearer ${accessToken ?? key}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify({ is_active: false }),
    },
  ).then(
    (res) => {
      if (!res.ok) sharingUser ??= userId; // try again next time
    },
    () => {
      sharingUser ??= userId;
    },
  );
  return stopping;
}
