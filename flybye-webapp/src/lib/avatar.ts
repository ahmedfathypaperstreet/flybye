import { supabase } from "@/integrations/supabase/client";

/**
 * The address of a headshot. The web app saves a full URL in `avatar_url`, the
 * phone app a path in the `avatars` bucket. Same rule as `avatarUrl` in
 * flybye-app/lib/features/profile/data/profile_repo.dart.
 */
export function avatarSrc(pathOrUrl: string | null | undefined): string | null {
  const value = pathOrUrl?.trim();
  if (!value) return null;
  if (/^https?:/i.test(value)) return value;
  return supabase.storage.from("avatars").getPublicUrl(value).data.publicUrl;
}
