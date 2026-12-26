export type SocialProvider = "google" | "apple";

const PROVIDERS: SocialProvider[] = ["google", "apple"];

/**
 * Which social sign-ins are switched on in Supabase (Auth → Providers).
 * Sending someone to a provider that's off lands them on a raw error page, so
 * the buttons only show for these. Falls back to none if the check fails:
 * email sign-in still works.
 */
export async function fetchEnabledProviders(): Promise<SocialProvider[]> {
  try {
    const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/auth/v1/settings`, {
      headers: { apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY },
    });
    if (!res.ok) return [];
    const { external } = await res.json();
    return PROVIDERS.filter((p) => external?.[p] === true);
  } catch {
    return [];
  }
}
