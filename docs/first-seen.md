# First-seen tracking persistence

Durable store: Supabase tables `lead_first_seen` (record_hash PK, state,
first_seen, source `date|backfill|observed`) and `lead_daily_counts`
(date+state PK, pending/issued/new_last30/total), migration
`supabase/migrations/20261224_first_seen.sql`, applied + seeded
2026-12-24 (17,018 hashes). RLS on, service-role only.

Why: `data/seen-ids.json` is not committed by the daily workflow, so
history reset every CI run — undated-feed new counts understated,
90/180-day averages impossible. The JSON file is now just a cache.

How it flows:
- `scripts/sync-states.mjs`: if `SUPABASE_URL` +
  `SUPABASE_SERVICE_ROLE_KEY` are in env, loads/merges the remote map
  before counting and upserts new/changed hashes + daily counts after.
  New undated records after tracking started are `observed` (count as
  new), not `backfill`.
- `scripts/persist-first-seen.mjs`: disk-state persist, called at the
  top of `deliver-subscribers.mjs`. The CI deliver step already has the
  Supabase secrets, so history accumulates daily even though the sync
  step has no env yet.
- No env (local dev): file-only, unchanged behavior.

## Still needed (GitHub UI, one edit)

Add env to the sync step in `.github/workflows/daily-sync.yml`
(workflow files cannot be pushed via the GitHub integration; the
secrets themselves already exist for the deliver step):

```yaml
      - name: Pull live data for 10 states and rebuild redacted public summaries
        env:
          SUPABASE_URL: ${{ secrets.SUPABASE_URL }}
          SUPABASE_SERVICE_ROLE_KEY: ${{ secrets.SUPABASE_SERVICE_ROLE_KEY }}
        run: node scripts/sync-states.mjs
```

Until then: history accumulates via the deliver step, but the site
summary's newLast30 is computed from the committed (stale) JSON.
After: counts use the full merged history. Optionally also add
`data/seen-ids.json` to the workflow's `git add` line as a backup.
