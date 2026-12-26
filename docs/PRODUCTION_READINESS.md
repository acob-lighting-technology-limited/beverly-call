# Beverly Call: production readiness

Last checked: 2026-12-26, on branch `feat/phase-1-outage-notice`. "Verified" lists what was run on that date. Nothing was run against production, the live database or the carrier.

## Verified
| Check | Result |
|---|---|
| Typecheck (`pnpm typecheck`) | passes |
| Tests (`pnpm test`) | 449 API tests and 77 web tests pass |

## Deployment shape
Static web app plus the API as one Vercel Function (`api/index.mjs`, 30 s limit) in the same project, so the session cookie is first-party. `/api/*` is rewritten to the function. Pushes to `master` deploy production at https://call.acoblighting.com. `vercel.json` runs `ingest` and `sweep` every minute and `purge` and `verify-audit` daily.

## Before releasing this branch
1. **Recording hosts.** Only `africastalking.com` and its subdomains are allowed by default. Confirm where live recordings come from:
   `select distinct split_part(source_url, '/', 3) from call_centre.recordings where source_url is not null;`
   Add any other host to `RECORDING_SOURCE_HOSTS` (the list replaces the default, so keep `africastalking.com` in it). A refused recording stays queued and is retried.
2. **Outage list.** The notice is on by default. Remove stale entries and reword anything meant only for agents, or switch off "Tell callers too" in Admin, Settings, Outages right after the release.
3. **A test call** with one outage listed, to hear the notice on the real line.
4. **Timing columns.** Apply `db/baseline/20261226100000_call_centre_call_timings.sql` after checking that the version is free in `supabase_migrations.schema_migrations`, which is shared with Beverly. Calls work without it, but no timings are recorded and the "Caller waiting" card stays hidden.
5. **Phone menu setting.** Apply `db/baseline/20261226110000_call_centre_phone_menu.sql`, checking the version the same way. Until then the standard menu plays and saving the Phone menu setting fails.

## Built since the first audit
Browser softphone, queue routing and agent dialling, hold queue, voicemail, callbacks, case pipeline, contacts and bulk SMS, shifts, and recording storage in SharePoint. See [ARCHITECTURE.md](../ARCHITECTURE.md).

## Not built
- Supervisor listen, whisper and barge audio (recorded and audited only).
- Load test.

## Not verified
- Calls, SMS, recordings and ratings end to end through the carrier.
- Whether every file in `db/baseline/` is applied to the live database.
- The Dockerfile in `apps/api`, backups and restore, uptime monitoring.

## Decisions and risks
- **Rate limiting is per function instance.** `@fastify/rate-limit` uses its in-memory store. On Vercel each instance counts separately, so the 8 per minute login limit is approximate. For a hard limit use a shared store (for example Upstash Redis).
- **Station scope.** `CALL_STATION_SCOPE` is unset, so it defaults to `off`: every agent can search every customer. Set `on` if agents should only see their own stations.
- **8-hour sessions cannot be revoked server-side.** Logout clears the cookie, but a stolen cookie works until it expires. Consider a shorter lifetime for admins.
- **Beverly token lifetime.** The Beverly access token inside the session may expire before 8 hours. The default database read mode does not depend on it.

## Smoke test after deploy
1. `GET /api/health` returns `{"status":"ok"}`.
2. Sign in as the super admin, an agent and a supervisor; each lands on its own screen and cannot open the others' routes.
3. Admin → System: connections show Connected, retention shows On schedule, the audit log loads and Verify reports an intact chain.
4. Place a test call and confirm it appears in the pipeline, then check the recording appears (needs the `ingest` schedule).
5. Trigger `GET /api/cron/purge` with the bearer secret and confirm a 200 with a result.
