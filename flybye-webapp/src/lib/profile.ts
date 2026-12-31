// Nothing visible: empty, spaces, or only invisible characters. Keep the same as
// is_blank() in supabase/migrations/20261231050000_complete_profiles.sql.
const BLANK =
  // eslint-disable-next-line no-control-regex, no-misleading-character-class
  /^[\s\u0001-\u0020\u007f-\u00a0\u00ad\u034f\u061c\u115f\u1160\u1680\u17b4\u17b5\u180b-\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\u3164\ufe00-\ufe0f\ufeff\uffa0]*$/;

export const isBlank = (value: string | null | undefined) => BLANK.test(value ?? "");

interface Details {
  display_name: string | null;
  avatar_url: string | null;
  role: string | null;
  company: string | null;
}

/** What Discover still needs before it lists someone. The database enforces it. */
export function missingForDiscover(p: Details): string[] {
  return [
    isBlank(p.display_name) && "your name",
    isBlank(p.avatar_url) && "a headshot",
    isBlank(p.role) && "your role",
    isBlank(p.company) && "your company",
  ].filter((x): x is string => !!x);
}

/** "a headshot, your role and your company" */
export const listInWords = (items: string[]) =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
