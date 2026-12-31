# FlyBye — Shared Backend (single source of truth)

Both apps (`flybye-webapp`, `flybye-app`) share ONE Supabase project:
**`pngjuliouszzhylkimsd`**. This folder is the canonical source for the backend.

```
supabase/
├── config.toml            # project ref + edge-function settings
├── migrations/            # canonical schema (apply via db push or paste)
│   ├── 20260816000000_unified_schema.sql
│   ├── …
│   ├── 20261226000000_admin_verification.sql   # /admin page + users can't verify themselves
│   ├── 20261226010000_verification_pending.sql # "Under review" after an ID is submitted
│   ├── 20261226020000_all_airports.sql # 4,135 airports with scheduled flights (OurAirports)
│   ├── 20261227000000_discover_privacy_and_flight_checks.sql # verified-only Discover, private rows, flight checks
│   ├── 20261228000000_linkedin_check.sql # only linkedin.com/in/... links
│   ├── 20261231000000_two_way_blocks.sql # blocks work both ways; location only for people you talk to
│   ├── 20261231010000_fake_names.sql # no names imitating FlyBye staff or the verified badge
│   ├── 20261231020000_airport_time_zones.sql # time zones for every airport; airport search
│   ├── 20261231030000_flight_rules.sql # one flight each, presence from the flight, stricter checks
│   ├── 20261231040000_chat_unread.sql # newest conversation first, unread counts
│   └── 20261231050000_complete_profiles.sql # Discover needs a name, headshot, role and company; no blank names
├── apply_fresh.sql        # schema + airport seed WITH a destructive reset preamble
│                          #   (use only to wipe & rebuild an empty/dev project)
├── seed/
│   └── airports_seed.sql  # 50 airports
└── functions/
    ├── airport-pois/      # terminal POIs via OpenStreetMap Overpass (both apps)
    ├── delete-account/    # in-app account deletion (both apps)
    └── flight-lookup/     # optional flight auto-fill (needs AVIATIONSTACK_KEY)
```

## Apply the schema
- Fresh/dev project: paste `apply_fresh.sql` into the SQL Editor (it drops & recreates), OR
- Migrations: `supabase db push` (uses `migrations/`).
- Then: **Auth → URL Configuration → Redirect URLs** add `flybye://reset-password` + your web origin.
  For production, set these under **Auth → URL Configuration**:
  - Site URL: `https://flybye.app` (the default is `http://localhost:3000`, and Supabase
    sends every link there when its redirect isn't on the list below)
  - Redirect URLs: `https://flybye.app/**`, `https://www.flybye.app/**`, `flybye://reset-password`,
    and `http://localhost:8080/**` for local development
- Google / Apple sign-in on the web: turn each on under **Auth → Providers**. The web app
  hides the buttons for any provider that's off.

## Airports
Saving a flight fails unless its airports are in `public.airports`.
`migrations/20261226020000_all_airports.sql` adds every airport with scheduled flights. `apply_fresh.sql`
has only the 50 seed airports, so run that file after it. To support another airport, add a row.

## Review ID verifications (`/admin`)
Admins approve or reject IDs at `https://flybye.app/admin` (sign in with a normal account; everyone
else gets a 404). The database enforces it: see `migrations/20261226000000_admin_verification.sql`.

Submitting an ID sets `profiles.verification_status` to `pending`
(`migrations/20261226010000_verification_pending.sql`). Someone already verified who submits again stays
verified until an admin decides on the new ID; rejecting it removes their verification.

Make an existing account an admin, in the SQL Editor. It returns one row when it worked:
```sql
insert into public.admins (user_id)
select id from auth.users where lower(email) = lower('OWNER_EMAIL_HERE')
returning user_id;
```

Until that migration was applied, users could mark themselves verified. This lists verified accounts
that have no approved request, to check by hand (demo profiles without a canned reply show up too):
```sql
select p.id, p.display_name, p.created_at
from public.profiles p
where p.verified
  and not exists (select 1 from public.verification_requests r
                  where r.user_id = p.id and r.status = 'approved')
  and not exists (select 1 from public.demo_personas d where d.user_id = p.id);
```
It can't spot someone who approved their own request. Those rows usually have no `reviewed_at`,
but so do approvals done by hand without setting it.

## Deploy edge functions (run from THIS repo root)
Use `./sb` instead of `supabase` — it pins the CLI to the FlyBye project and
the account that owns it, whatever account `supabase login` is on.
One-time: `cp supabase/.deploy.env.example supabase/.deploy.env` and paste an
access token from the owning account (supabase.com → Account → Access Tokens).
```
./sb projects list                                 # sanity check: FlyBye's account
./sb secrets set AVIATIONSTACK_KEY=<key>           # for flight-lookup
./sb functions deploy airport-pois
./sb functions deploy flight-lookup
./sb functions deploy delete-account
```
`airport-pois` and `delete-account` need no secrets — Supabase injects `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`.

## Not here (on purpose)
- The `mcp` function stays in `flybye-webapp/supabase/functions/` — it is auto-generated by the
  Lovable Vite plugin from `flybye-webapp/src/lib/mcp/`, so it is a web-build artifact, not shared source.
- Removed as obsolete: `process-email-queue` (email tables were dropped), `revenuecat-webhook` (no paid tiers in v1).
