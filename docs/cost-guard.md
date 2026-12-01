# Cost guard (backend)

What it is: one place that answers "may this caller do this now?" before anything that spends money or a scarce resource runs.
Code: `backend/src/lib/cost/`. Counters: table `cost_guard_counters` (migration 038, applied by hand). Admin read: `GET /api/admin/cost`.

## Layers (all booked in one atomic database call)

1. the caller's own daily cap: signed-in user, signed install (see "Identity"), or, with no proof, the address's anonymous allowance
2. the address, per hour (the real client address: `Fly-Client-IP` on Fly, `req.ip` elsewhere; IPv6 by /64)
3. the address, per day (sized for a carrier NAT or a household)
4. the feature's daily dollars (booked at a list price per call; the environment can only lower the budget and only raise the price)
5. the whole product's daily dollars (a ceiling written in code, `HARD_CEILING_USD`, that the environment can only lower)

plus the kill switch, which needs no database.

## Modes and flags (defaults change nothing for users)

| Setting | Default | Meaning |
|---|---|---|
| `COST_GUARD_MODE` | `report` | `off`, `report` (counts and logs what it WOULD refuse, refuses nothing), `enforce`. A typo means enforce. `COST_GUARD_MODE_<FEATURE>` overrides one feature. |
| `COST_KILL_SWITCH` | unset (running) | any value except `0/false/off/no` stops every killable feature (503). `COST_KILL_FEATURES=extract_llm,...` narrows it. Applies in every mode. |
| `COST_DAILY_BUDGET_USD`, `COST_BUDGET_<FEATURE>_USD` | code values | can only lower the code ceilings |
| `COST_<FEATURE>_{USER,INSTALL,ANON,ADDR}_DAILY`, `_ADDR_HOURLY` | see `lib/cost/config.ts` | caps in calls |

Features: `authorize` (free, small cost), `extract_llm` (paid: model call), `extract_fetch` (free: page fetch), `install_issue`.

Store down: in `enforce` a PAID feature fails closed (503; the caller uses its free path), a free feature fails open and reports `degraded`.
In `report` nothing is ever refused.

## Identity

The server only believes what it can verify: a Supabase access token, or a signed install token (`X-Install-Token`, HMAC, secret
`INSTALL_TOKEN_SECRET`, at least 32 characters; `INSTALL_TOKEN_SECRET_PREV` for rotation). A header that only claims an id (`X-Install-Id`)
is not an identity for caps. No secret set = install tokens are neither issued nor accepted. Issuing is capped per address.

## POST /api/realtime-tts/authorize (speech sessions)

Flow: the guard books the session first (per caller, per address, dollars; `authorize` feature). In `report` mode the old in-memory
quota (`lib/ttsQuota.ts`) still decides and the guard only counts what it would have refused. In `enforce` mode (`COST_GUARD_MODE_AUTHORIZE=enforce`)
the guard decides, and the old quota is only the fallback when the counters cannot be read.

What the app sees in enforce mode:

| Answer | Meaning | What the Android app does |
|---|---|---|
| 402 `QUOTA_EXCEEDED` | this caller's own daily allowance is used (signed install: 40 sessions, signed-in user: 200, no proof: 25 per address) | uses the phone voice for 10 minutes (it has no Retry-After for 402) |
| 429 `RATE_LIMITED` + `Retry-After` | the address is busy (120 per hour, 400 per day across everyone behind it) | phone voice until `Retry-After`; **no 10 minute silence for anyone else** |
| 503 `TTS_UNAVAILABLE` + `Retry-After` | the day's dollar budget is spent or the kill switch is on | phone voice until `Retry-After` |

The ten-minute silence after a 402 is the Android client's own cooldown (`TtsChainModels.kt` `cooldownQuotaMs`), per phone and for all languages. The backend now
sends a 402 only for the caller's own allowance, so a 402 is no longer caused by the neighbours on a shared network. No client change is needed for that.

Identity: the Android app sends no identity today (it never sent `X-Install-Id`), so every phone is "no proof" and shares its address's
allowance of 25 a day. A signed install token (`POST /api/install/register`, header `X-Install-Token`; separate app change) gives each install its own allowance.
`CLIENT_ADDRESS_MODE=fly` makes the old per-address limiters use `Fly-Client-IP` and stops all anonymous callers sharing one bucket in the tier limiter.

## Reading it

`GET /api/admin/cost[?day=YYYY-MM-DD]` with `x-admin-key`: per feature booked dollars against the budget, would-deny and denied counts,
busiest callers and addresses by hashed key. Or in SQL: `select * from cost_guard_snapshot(current_date, 20);`.

## Rollout order

1. Apply migration 038 (idempotent; rollback in `supabase/rollbacks/038_rollback.sql`). Until then the guard logs `store_unavailable` in report mode and lets requests through.
2. Deploy with the defaults. Read `GET /api/admin/cost` and the `cost_guard` log lines for a day: `wouldDeny` per feature and reason shows who would have been refused.
3. Set `INSTALL_TOKEN_SECRET` (new Fly secret) when the app change that stores and sends the token has shipped (separate PR).
4. Flip one feature at a time: `COST_GUARD_MODE_EXTRACT_LLM=enforce` first, then `COST_GUARD_MODE_AUTHORIZE=enforce`, then `COST_GUARD_MODE=enforce`.
5. Roll back by setting the mode back to `report` (or `off`); the kill switch is the emergency stop.

The SQL was run on a throwaway Postgres 16 (re-apply is a no-op; 60 parallel bookings against a cap of 20 admit exactly 20; a failed
booking leaves no partial counts; anon and authenticated cannot call or read).

## Per-app caps on /api/tts: Lullaby Haven (`tts_lullaby`)

Code: `backend/src/middleware/appQuota.ts`, mounted on `/api/tts` after the old limiters and `requireAuth`. It applies to POST requests that
start a synthesis (`/`, `/stream`, `/job`, `/cloned`, `/job-cloned`) and carry `X-App-Id: lullaby-haven`. Anything else is untouched.
`X-App-Id` is a claim: a caller that drops it is simply not in scope (it still meets the old per-minute limiters).

| Setting | Default | Meaning |
|---|---|---|
| `COST_GUARD_MODE_TTS_LULLABY` | `report` | `off`, `report` (books, logs `would_deny`, refuses nothing), `enforce`. `COST_GUARD_MODE=enforce` alone does NOT enforce it (opt-in); `COST_GUARD_MODE=off` turns it off. A typo means enforce. |
| `COST_KILL_SWITCH=1` + `COST_KILL_FEATURES=tts_lullaby` | unset | pause this app only: 503 `TTS_PAUSED` with Retry-After, in every mode. Without `COST_KILL_FEATURES` the global kill switch stops it too. |
| `COST_TTS_LULLABY_INSTALL_DAILY` | 30 | per signed install token (the client's own limit is 10 a day; 3x covers a cache clear or reinstall re-narrating the 6 stories, plus retries) |
| `COST_TTS_LULLABY_ANON_DAILY` | 40 | no proof (every Lullaby phone today): per address, about 4 phones at 10 |
| `COST_TTS_LULLABY_ADDR_HOURLY` | 30 | per address per hour, all callers (the contract suggested 20; 30 leaves room for first-run narration of the 6 stories by 4 phones) |
| `COST_TTS_LULLABY_ADDR_DAILY` | 120 | per address per day across installs behind it (carrier NAT) |
| `COST_TTS_LULLABY_USER_DAILY` | 60 | a verified signed-in user (Lullaby has none today) |
| `COST_BUDGET_TTS_LULLABY_USD` | 5 | the app's daily dollars at $0.01 a narration (a guess, not measured) = 500 narrations; the environment can only lower it |
| `COST_APP_QUOTA_DEADLINE_MS` | 1500 | how long the quota layer (token check plus counter call) may take before the narration is let through unrefused and logged `allowed_degraded` / `quota_timeout`; allowed 50 to 10000, anything else is ignored. Without it a dead database would hold every narration for about 16 s (the Supabase client's retries) before failing open |

Refusals (enforce only), in the shape the Lullaby client honours (it backs off only on 429 and 503, using Retry-After):
429 `QUOTA_EXCEEDED` with `scope` `device_day` (signed install) or `address`; 503 `TTS_UNAVAILABLE` with `scope: app_day` (the app's budget or the
product ceiling is spent); 503 `TTS_PAUSED` (kill switch). A request that ends in a 4xx or 5xx is given back, so failed retries do not use up
the day. Fails open in every mode: if the counters cannot be read, the call takes longer than the deadline, or anything in the layer throws, the narration goes through and is logged as `allowed_degraded` (`store_unavailable`, `quota_timeout`, `quota_error`); only a real cap hit and the kill switch ever refuse. Read counts at
`GET /api/admin/cost` (feature `tts_lullaby`). Not implemented here: the per-`X-Request-Key` de-duplication and the text allowlist from the
app's `docs/tts-quota-contract.md`, and caps per `X-Device-ID` (a claim, so not an identity here). With `AUTH_ANON_MODE=enforce`
add `/api/tts` to `AUTH_ANON_ALLOW`, or Lullaby (no token) gets 401 before this runs.

## POST /api/extract

Flags (all default to today's behaviour):

| Setting | Default | Meaning |
|---|---|---|
| `EXTRACT_FETCH_MODE` | `report` | `enforce`: refuse private/internal addresses (loopback, private ranges, link-local metadata, Fly private network `fdaa::/16`, v4-in-v6), non-web schemes and ports, credentials in the URL; 10 s deadline, 2 MB body limit, web content types only, redirects re-checked, address checked again at connect time (DNS rebinding), at most `EXTRACT_MAX_CONCURRENCY` (6) extractions at once. `report`: the old fetch runs and what would have been refused is logged. **Flip this first: no real reader is affected.** |
| `EXTRACT_ROBOTS_MODE` | `off` | `report` / `enforce`: honour the site's robots.txt (cached 1 h per site) |
| `EXTRACT_LLM_MODEL` | `claude-sonnet-4-6` | the model that cleans the text; a Haiku-class model costs about a third per article, change only after reading a few outputs. The booked price follows the model (worst case $0.15 Sonnet, $0.05 Haiku) |
| `EXTRACT_MAX_RETURN_CHARS` | 1,000,000 | bound on the text returned |
| `COST_GUARD_MODE_EXTRACT_LLM`, `COST_GUARD_MODE_EXTRACT_FETCH` | `report` | per-feature override of the guard mode |

A repeat of the same URL (same `clean` flag and model) is answered from an in-memory cache for 6 hours: no fetch, no model call, nothing booked. It is an optimisation only (per machine, lost on restart); no limit depends on it.

When the model pass is refused (budget spent, caller over its allowance, kill switch on, or counters unreachable in enforce mode) the route still
answers with the readability text and `"degraded": "budget"` (or `"unavailable"`). The app gets its article either way.
Anonymous callers (the Android app today sends no token) get a small model allowance per address (3 a day); a signed install gets 8; a signed-in user 30.
