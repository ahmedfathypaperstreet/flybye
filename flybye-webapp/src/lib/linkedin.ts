// Keep the same as supabase/migrations/20261228000000_linkedin_check.sql,
// which enforces it.
const PROFILE_LINK = /^(https?:\/\/)?([a-z0-9-]+\.)?linkedin\.com\/in\/[^\s/?#]+\S*$/i;

export const LINKEDIN_ERROR = "Use your LinkedIn profile link, like https://linkedin.com/in/you.";

/** The link as https://..., `null` when blank, or `undefined` when it isn't a LinkedIn profile. */
export function parseLinkedinUrl(input: string): string | null | undefined {
  const text = input.trim();
  if (!text) return null;
  if (!PROFILE_LINK.test(text)) return undefined;
  return `https://${text.replace(/^https?:\/\//i, "")}`;
}
