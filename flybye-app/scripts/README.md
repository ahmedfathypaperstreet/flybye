# Operator scripts

## Setup

```bash
cd scripts
npm install
```

Then export two env vars (the service-role key is in Supabase → Project Settings → API → `service_role` `secret`):

```bash
export SUPABASE_URL='https://pngjuliouszzhylkimsd.supabase.co'
export SUPABASE_SERVICE_ROLE_KEY='eyJ...'   # KEEP THIS SECRET
```

## Scripts

| Command | What it does |
|---|---|
| `npm run seed` | Creates the App Review account + 3 verified demo professionals at each of 12 launch airports (JFK, LGA, EWR, LAX, SFO, ORD, ATL, MIA, BOS, DFW, LHR, DXB). Idempotent — re-running refreshes their presence; they stay visible for 14 days, so re-run at least every two weeks. |
| `npm run seed -- --remove` | Deletes every `demo-*@flybye.app` user (do this before public launch). |
| `npm run strip-headshots` | Lists stored headshots that still carry hidden metadata, such as the GPS position. With `-- --apply --backup <folder>` it saves each original in that folder and replaces the photo with a clean copy. Delete the backup once checked. |
| `npm run warm-pois` | Pre-loads the lounges/shops/food cache for the launch airports (Overpass takes 30s+ per airport, so do this before testers arrive). Pass IATA codes to warm specific airports: `npm run warm-pois -- JFK SFO`. |

`seed` also creates the App Review login, `reviewer@flybye.app`. The first time, set its password with
`export REVIEWER_PASSWORD='...'`. Keep it in a password manager and in App Store Connect, never in this
repo, which is public. If the account already exists, `seed` leaves its password alone; change it in Supabase.

## admin.sh

Bash CLI for the verification queue and reports. See `./admin.sh help`.
Set `DATABASE_URL` (Supabase → Project Settings → Database → URI) before using.
