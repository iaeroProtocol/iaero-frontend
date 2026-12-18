# Release B: website speed (transaction path, receipts, two display fixes, forecast price rule)

Branch `perf-b`, starting at `8f17f92` (Release A, live in production). Commits: `5c70be6` (B1–B3),
`4639dee` (L1, L2, F1), `f4e4be3` (this testlog), `6a95a94` (B5, bootstrap refresh-ahead), then the
fix for the B5 review's Medium M-1 on top. Commits 1–4 are unchanged.
Scope: the sender steps before each wallet prompt (B1), the extra block proof per read after a
confirmed transaction (B2), receipt waiting for 200 ms blocks (B3), chain ID + block together (B4),
the owner's two Lows from the Release A review (L1, L2), the owner's forecast price rule (F1) and
the bootstrap refresh-ahead (B5).
Not touched: the relay lanes and caches in `worker/app-api.ts` (beyond L2 and B5's bootstrap), the
recorder, `config/`.

## Results

| Check | Result |
|---|---|
| `npx tsc --noEmit` | pass |
| `npx vitest run --maxWorkers=2` | 97 files, 1,662 tests, all pass (was 95 files, 1,616 tests; 96 / 1,650 at `f4e4be3`; 97 / 1,658 at `6a95a94`) |
| `npm run build:pages` | `PAGES_BUILD_COMPLETE`, 107 files, release path check passed, `published:false` (wrangler `--dry-run` inside the script, `WRANGLER_SEND_METRICS=false`; no upload) |
| Hand mutants (15) | 14 killed, 1 equivalent (survived); see "Hand mutants" and B5 |
| New tests on `8f17f92` | 24 of the 34 B1–F1 tests fail there; the other 10 are "still refuses / still unchanged" checks and pass on both |
| B5 tests on `f4e4be3` | all 8 fail there (the 2 unchanged-path tests only because their fixture spies on the new `refresh()`) |
| M-1 tests on `6a95a94` | all 4 fail there: the timeout and abort tests time out (no produce limit); the dead-job and late-write tests fail on the missing `BOOTSTRAP_REFRESH_LEASE_MS` constant. The dead-job test also runs its scenario with a 90 s refresh lease, which reproduces the reviewer's 503 after 40 s |

No network beyond `npm ci`, no RPC, Keychain, `.env`, Cloudflare account or GitHub access. No anvil.
The only local server is the B5 test's in-memory Miniflare D1 on 127.0.0.1:8881, disposed after the
file (the existing `bootstrap-cache.test.ts` already starts one on a random port). Vitest ran with
`--maxWorkers=2`.

New tests (34): `perf-release-b-transactions` 26 (new file), and one or two each in `xiaero-multicall`,
`liq-v3`, `display-retention`, `app-read-caches`, `yield-freshness` (2), `iaero-yield`, `liq-yield`.

Changed existing tests (intended behaviour change only: the old 30-minute earned-price rule, F1):
- `yield-freshness.test.ts`: "expires prices at their original deadline…" now expects the pending
  values to blank at 30 min and the earned APY to stay until 7,200 s; "expires an aligned … APY
  ratio" and "bounds legacy reports by their observation cutoff" use 7,200 s + 1 (the latter also
  checks 7,200 s is still fresh); "keeps canonical USDC … when another pending token price expires"
  now expects the earned APY to stay (its price is 31 min old).
- `iaero-yield.test.ts` "keeps market, report and earned-price deadlines…": earned price 7,199 s old.
- `liq-yield.test.ts` "refuses stale-price…" (7,201 s) and "binds legacy income without an explicit
  price timestamp…" (cutoff 7,191 s old, same `now+9000` expiry).
- `protocol-yield-display-cache.test.ts` "never retains an earned APY whose price evidence has
  already expired": 7,201 s.
- 5 of these 8 fail on `8f17f92` (they now assert the 2 h rule); 3 pass on both.

`REVIEWED_CLIENT_SOURCE.json`: `src/protocol/streamingClient.ts` is a recorded reviewed file. Its new
SHA-256 is recorded with `priorPerfReleaseBSha256` and a `perfReleaseBChange` note (the
`live.test.ts` "reviewed client identity" test checks it; `independentReview` stays `PENDING`).

## B1. Sender steps before each wallet prompt

Before (per prompt): guard 1 = relay chain ID, then wallet identity; simulation; guard 2 = the
same; browser lock + journal entry; guard 3 = the same; viem's wallet `eth_chainId`; recovery
baseline = latest block, then nonce; wallet request.

1. Relay chain ID once per session (`src/live/read-http-fetch.ts:66-86, 94-105`; wired in
   `src/live/client.ts:25`). `createRelayChainCache` keeps a relay URL only after a successful
   `0x2105` answer; errors and other chains are never stored (the next check asks again). Module
   scope (`sessionRelayChain`), keyed by the full relay URL. Applies to every client on the page's
   relay transport, so display reads and `readAccount` also stop paying the chain round trip.
   The two facts it relies on, checked in the code:
   - Display reads: `worker/app-api.ts:125` sends every non-simulation request through
     `relayBaseDisplayRead`, which prepends its own `eth_chainId` to the same upstream batch and
     refuses anything but `0x2105` (`server/read-rpc-relay.ts:18-24`). A relayed `eth_chainId` is
     itself attested this way.
   - Simulations (`eth_call` with `from`, `eth_estimateGas`, `eth_simulateV1`): `worker/app-api.ts:126`
     awaits `bootstrap()` before forwarding to `urls[0]`. The bootstrap is `inspectBootstrap`, whose
     first line requires `getChainId()===8453` for every configured URL
     (`server/bootstrap.ts:18`), or the D1/isolate copy of that proof keyed by the bootstrap cache
     key over the same URLs (`worker/app-api.ts:70-77`). So "verified chain 8453 for that RPC URL"
     holds, with the proof up to 60 s old (5 s with service errors). Same-origin only:
     `worker/pages.ts:32`; the local preview proxies to the production app.
   - Tests: existing `read-rpc-relay.test.ts` (wrong chain refused; simulations held behind the
     bootstrap) plus the new "relies on the bootstrap refusing a non-Base RPC…" (no simulation is
     forwarded when the bootstrap fails).
   The wallet's own account and network checks still run in every guard (`identity` in
   `createGuardedSender`, unchanged).
2. Guard 2 removed (`src/protocol/streamingClient.ts:34-49`). Guard 3 is the same `guard()`
   function, runs inside `trackBrowserTransaction` after the lock and the journal write and before
   `write`, and on failure calls `journal.complete()` (clears the record) and rethrows the same
   error. No write happens either way and no journal entry or lock outlives the failure.
   Differences, both before any write: (a) the lock and previous-journal checks now run first, so
   in a double fault ("wallet changed" and "another transaction is confirming / unresolved") the
   latter's message wins; (b) a failure that guard 2 used to catch now writes and clears a journal
   record (two `saero:pending-changed` events), exactly as a guard-3 failure always did.
   Tests: wallet account change, network change and relay-chain change during the simulation are
   refused with no write and an empty journal; the pre-existing `live.test.ts` "refuses a changed
   account/network during simulation" tests pass on guard 3 alone (mutant M1).
3. Recovery baseline beside the simulation (`streamingClient.ts:38-41`, `client.ts:170-195`,
   `src/live/submission-recovery.ts:9-28, 35, 51`). `walletSender` takes an optional read-only
   `prepare()` that runs beside `simulateContract` (`Promise.all`; a failing `prepare` becomes
   `undefined` and never fails the send) and passes its result to `write`. `createGuardedSender`
   uses `readRecoveryBaseline(client,user)`: the same two dependent reads as before (latest head,
   then this account's nonce at exactly that block, each bounded to 15 s). `write` puts it in a slot
   that the next `eth_sendTransaction` / `wallet_sendTransaction` consumes (cleared in `finally`
   either way); `submitWithChainRecovery` uses it only if it is for the same account and well
   formed, otherwise it reads the baseline itself exactly as before. The `current()` check right
   before the wallet request is unchanged. It is complete before the lock, the journal and the wallet
   request. Taken before the lock instead of after it: every `createGuardedSender` caller runs inside
   the cross-tab `walletWorkflow` lock (`session.ts:13-16`; `provider.tsx:311` for provider flows,
   deposit and sweep; `xiaero-view.tsx:209` for xiAERO), so no other tracked transaction from this
   browser can be mined between the baseline and the send.
   Not done: "as one batched request". The nonce must be read at exactly the block the head read
   returned; a `latest` nonce in the same batch can come from another block on a load-balanced
   provider and would widen what recovery may adopt. The two reads stay dependent but now overlap the
   simulation.
   Tests: head and nonce are read while the simulation is still held, complete before
   `eth_sendTransaction`, and are not read again; recovery finds the mined call from a prepared
   baseline without reading a new one; another account's or a malformed baseline is replaced by a
   fresh read; a wallet change after a prepared baseline still prevents the wallet request.

## B2. One block proof per step after the first confirmed transaction

- Header batching (`read-http-fetch.ts:90-99`): `eth_getBlockByNumber` without transactions goes
  through a batched viem HTTP transport (`batchSize 4`, `wait 0`), so the receipt anchor's two
  headers (`receipt-read-client.ts:89-91`, code unchanged) travel as one JSON-RPC request. Blocks with
  transactions (submission recovery) stay direct. The anchor check itself is unchanged.
- One proven head per step:
  - xiAERO (`src/live/xiaero-client.ts:227-237, 243-244, 291, 304-306`): `approve` takes the head
    once (`client.getBlock()`, i.e. the receipt client's anchor proof after a confirmed step), reads
    the allowance at that block and hands the header to the next readiness check (`entryReady`),
    which consumes it. `submit` clears it before every wallet request, so a head never crosses a
    write. Same header validation as before.
  - LIQ V3 (`src/live/liq-v3.ts:33-38, 46`): the stake check's wallet balance and the allowance read
    at the block `verifyLiqDeployment` proved; the claim's `earned` at the block `verifyLiqCore`
    proved. (Before a confirmed transaction these were reads at `latest`; now they read at the
    verified block, which costs no extra round trip.)
  - Legacy flows in `client.ts`: nothing to change. `legacyStake` is retired (`liveReason` refuses
    it); `legacyWithdraw` reads its three values concurrently (one shared proof already);
    `legacyClaim`, `oldAutoWithdraw` and each `oldAutoClaim` group have one read before their send.
  - Simulations keep proving their own fresh head (not pinned to the step's block), so what is
    simulated is unchanged; with B1 the simulation and the baseline share one proof.
- Tests: a header pair is one HTTP request (blocks with transactions are not batched); the receipt
  anchor proof is one HTTP request; an anchored xiAERO approve + stake proves the head 3 times
  instead of 4 and reads the allowance at the proven block; LIQ V3 stake and claim make no read
  off the verified block.

## B3. Receipt waiting for 200 ms blocks

- `src/live/confirmation.ts:7-14, 53`: viem's watcher gets `pollingInterval: 400` (a caller's own
  value would win).
- Fallback (`confirmation.ts:19-23, 30-37, 55`): while the watcher is alive the loop keeps its 5 s
  cadence (unchanged load). When the watcher fails (any non-"not found" error, which viem retries
  itself), `fallback` is set and the current pause is woken; the first fallback poll is 1 s later,
  then every 2 s. Replacement (`if(replaced)throw error`), the `finished` checks, the hash check and
  the canonical-block check are the same lines as before.
- Receipt reuse (`src/live/receipt-read-client.ts:11-29, 111, 120-124`): when
  `waitForTransactionReceipt` has proved a successful receipt canonical (same scope), it is kept
  once. The next `getTransactionReceipt` for the same hash returns it only if it is at most 60 s old
  and the remembered block for that hash (which a reconciliation would change) still matches its
  number and hash; otherwise, and on every later read, it fetches and proves as before. `reset()`
  clears it. This serves the xiAERO wrap flow's read-back after the stake (`xiaero-client.ts:321`)
  and the deposit summary (`deposit.ts:113`); both use the same receipt client as their sender.
- Tests: 400 ms is passed; polls at 1 s, 3 s, 5 s after a 503; 5 s cadence while the watcher is
  alive and a switch to 1 s after a mid-pause failure; replacement still refused with no fallback
  poll; an orphaned receipt still not accepted in the fallback; the flow receives the exact receipt
  the sender proved (same hash, block and logs) with no second fetch or header read, only once;
  another hash, a reset, an expired (> 60 s) proof and a changed receipt block all fetch again; a
  reverted receipt is never reused.

## B4. Chain ID and block together

Already done by Release A: `xiaero-client.ts:91` (`verifyXiDeployment`) and
`liq-v3-deployment.ts:24` (`snapshot`) use `Promise.allSettled` and judge the chain first; tests in
`xiaero-multicall.test.ts` ("reads chain ID and block together, but still judges the chain first",
"LIQ snapshot reads chain ID and block together…"). No change; with B1 the chain ID now resolves
from the session cache.

## L1. Recovery hides the frame on screen (owner: fix)

`src/live/xiaero-view.tsx:80-87, 119, 132`: `sharedNow` is a ref set to `shared` on every render;
`invalidateDisplay` records `supersededSharedFrame(epoch, sharedNow)`, i.e. the frame on screen when
the invalidation runs. Manual `recover` runs it after awaiting `reviewPendingTransaction`, so a
provider frame committed during that await is now the one hidden. The automatic path
(`useXiPending`) already used the latest render's callback and is unaffected.
Test (`display-retention.test.ts`, fails on `8f17f92`): the floor computed after an awaited review
hides the frame committed during the await; the click-time floor left it visible; a newer frame
shows again; the component reads `shared` through the ref.

## L2. Only successful valuations are cached (owner: fix)

`worker/app-api.ts:134-137`: the entry for the key is deleted, and a new one is stored only when
`source!=='unavailable'` and `valueWad!==null`; 60 s and 1,024 entries as before.
Test (`app-read-caches.test.ts`, fails on `8f17f92`): an `unavailable` answer during a quote outage
is not stored; the next request quotes again and gets a value; that value is served for 60 s and
re-quoted at 61 s; a later outage stores nothing.

## F1. Forecast price limit (owner decision, 13 Nov 2026)

`src/protocol-data/yield-freshness.ts:5-13`: `EARNED_YIELD_PRICE_MAX_AGE_SECONDS=7200` with the
`[DECISION 2026-11-13, owner]` comment. `config/protocol-yield.json` is not edited.

| Use | Place | Decision |
|---|---|---|
| `earnedPriceExpired` | `yield-freshness.ts:21, 27` | 7,200 s |
| earned-price deadline in `nextDeadlineMs` | `yield-freshness.ts:28` | 7,200 s |
| iAERO forecast saved-estimate `expiresAt` | `src/live/iaero-yield.ts:43` | 7,200 s |
| LIQ APR measured-income expiry (`sourceExpiresAtMs`) | `server/liq-yield.ts:31` | 7,200 s |
| LIQ APR `freshness.earnedPriceExpired` gate | `server/liq-yield.ts:30` | 7,200 s (via `yieldFreshness`) |
| pending-asset prices (`pendingTimes`, `expired`, their deadlines) | `yield-freshness.ts:19-20, 22, 28` | 1,800 s (unchanged) |
| pending price note | `src/protocol-data/yield-display.ts:24` | 1,800 s (unchanged) |
| `earnedPriceObservedAt` validation (not in the future) | `src/protocol-data/validate-report.ts:9, 14` | no age rule; unchanged |
| `earnedPriceObservedAt` type | `src/live/use-protocol-yield.ts:6` | type only |
| recorder: `earnedPriceObservedAt` produced | `src/protocol-data/yield-model.ts:98-153` | unchanged (recorder) |
| recorder: pending/boundary price freshness | `server/yield-engine.ts:169`, `server/yield-current-prices.ts:17, 30`, `worker/d1-store.ts:23` | 1,800 s, unchanged (recorder) |
| price feed fetch age | `server/yield-prices.ts:17` (used by the recorder and the LIQ forecast fallback's USDC reference) | 1,800 s, unchanged |
| `YIELD_REPORT_MAX_AGE_MS` (15 min report age) | `yield-freshness.ts:4` | unchanged |

The Overview's protocol-yield card shows the same earned APY through `currentYieldDisplay`, so it
now stays up to 2 h after its price time as well (intended).
Tests (fail on `8f17f92`): a 40-minute earned price keeps the earned APY, the iAERO forecast and the
measured-income LIQ APR; 7,200 s is still fresh; 7,200 s + 1 blanks them (forecast reason "Price
observations expired…", LIQ APR `unavailable` when no published forecast is available); a 40-minute
pending price is still expired (asset value blank, subtotal partial, note "expired"); the earned
deadline is scheduled at 7,200 s.

## B5. Bootstrap refresh-ahead (coordinator, 13 Nov; measured on live `8f17f92`)

Measured by the lead: in 1 of 3 "Claim USDC" runs the simulation took 3,355 ms (others 54–84 ms), and
`/api/contracts` has shown about 3.4 s at the same moments. Cause: once the shared verified bootstrap
expires (60 s, or 5 s with `serviceErrors`), the first request takes the D1 lease and rebuilds inline
on the 100 CU/s background lane (about 3.4 s) and everyone else polls every 500 ms, including a
simulation just before a wallet prompt.

- `worker/bootstrap-cache.ts:14-20`: `BOOTSTRAP_REFRESH_AHEAD_MS=15000` and `refreshAheadDue(value,
  expiresAt, now)`: true only when the copy's lifetime is longer than 15 s (the 60 s one) and
  `0 < expiresAt - now < 15 s`.
- `bootstrap-cache.ts:23-50`: `run()` is unchanged in behaviour; its row read (`cached`), lease
  statement (`lease`) and produce-validate-write-release block (`produceUnderLease`) are moved,
  verbatim, into helpers so `refresh()` uses exactly the same SQL, `valid()` check and write.
- `bootstrap-cache.ts:52-60` `refresh(key, produce)`: one attempt, never waits. If the shared row
  is valid and no longer due (another isolate already refreshed it), it returns that row. Otherwise
  it tries the lease once; if someone else holds it, it returns `undefined` (no refresh). If it gets
  the lease, it produces, validates and writes exactly as `run()` does, and releases the lease.
- `worker/app-api.ts:82-84`: the producer and the "kept in this isolate" rule
  (`min(now, verifiedAt) + lifetime`) are lifted out of the inline path unchanged, so the inline
  path and the refresh share them.
- `app-api.ts:86-103` `refreshAhead(id)`: runs only with `options.waitUntil` and a cache that has
  `refresh()` (`pages.ts:60` passes both); otherwise nothing changes (tests, local server). When the
  isolate's copy is due, it records `store.refreshing` (a start time, a plain number; never the job)
  and hands ONE background job to `waitUntil`: `refresh()`; a result for the same identity replaces
  the isolate copy only if its own expiry is later. A failure is swallowed: nothing is cached, the
  served copy keeps its expiry, the lease is released by `refresh()`. One refresh per isolate at a
  time: `store.refreshing` blocks another for up to 30 s (the refresh lease's lifetime, in case an
  invocation is cut off; 90 s before the M-1 fix); across isolates the D1 lease does the same. An
  identity change clears the flag.
- `app-api.ts:106-110` `bootstrap()`: a hit from the isolate store, or a copy just read from D1, is
  returned at once as before, and then `refreshAhead` is called. The response never awaits the
  background job. Expired copies take exactly today's inline path (`run()`: lease, rebuild, others
  poll).
- Equivalence: no copy is served past its own `expiresAt` (`cachedBoot` and the D1 read keep their
  checks); a hit never changes an expiry; a refreshed value gets its own expiry from its own
  `verifiedAt`, written to D1 by the same statement; the same producer, validity check and lease
  are used; the store holds only plain data.
- The 5 s `serviceErrors` lifetime: refresh-ahead does NOT apply. A 15 s window is longer than the
  whole 5 s lifetime, so every request would start a rebuild: back-to-back verification on the
  background lane (shared with `/api/liq-yield` and the history reads) for as long as anyone is
  active, exactly while a provider or domain is already failing. The 5 s rule exists to retry a
  partial proof promptly, which the inline path still does. If production often runs with
  `serviceErrors` (check `/api/contracts`), the stall remains in that state; a smaller window for
  that case would be an owner decision.
- Cost: while any visitor is active, the shared bootstrap is rebuilt about every 45 s instead of
  every 60 s (about 1.3× the background-lane CU for verification), plus one D1 row read per due
  refresh attempt.
- Tests (`test/bootstrap-refresh-ahead.test.ts`, 8, real local D1): due only in the last 15 s of a
  60 s copy, never for a 5 s copy or an expired one; with 10 s left the copy is served while the
  background rebuild is still held, exactly one rebuild runs and its result is kept with its own
  60 s expiry (isolate and D1) and served after the old expiry; a second request in the same
  isolate and a request in another isolate during the refresh start no second rebuild (the other
  isolate's lease attempt returns nothing); a failed background rebuild leaves the isolate copy, D1
  row and lease table unchanged, caches no error, and at the original expiry the next request waits
  for an inline rebuild; a lease held elsewhere means no refresh and the copy is served; a shared
  row another isolate already refreshed is adopted without a rebuild; an expired copy is rebuilt
  inline as before; the 5 s copy and a service without `waitUntil` never refresh. Existing
  `bootstrap-cache`, `app-read-caches`, `bootstrap-isolation`, `read-rpc-relay` and `pages-api`
  tests pass unchanged.
- Review Medium M-1 (fixed): a background refresh lives only on `waitUntil` (about 30 s after the
  response). In `6a95a94` a rebuild running past that (slow provider, 429 retry-after, up to 15 s of
  lane queueing per call, 20 s timeouts) was dropped without its `finally`, leaving its 90 s lease.
  Copies then expired on time in every isolate, and every request needing verification
  (`/api/contracts`, simulations, quotes, reward values, liq-yield) polled in `run()` for 40 s and got
  503 "Contract verification is in progress" until the dead lease lapsed, 75–90 s after the copy's
  expiry (reviewer's local D1 reproduction: 503 at +100 s, the next 200 only at +140 s). Before B5
  the same state needed an inline rebuild of about 55 s; B5 made about 30 s enough. Fix:
  - `worker/bootstrap-cache.ts:21-28`: `BOOTSTRAP_REFRESH_PRODUCE_MS=20000`,
    `BOOTSTRAP_REFRESH_LEASE_MS=30000` (both overridable for tests).
  - `:36`: `lease()` takes a lifetime; `run()` still passes none and keeps 90 s.
  - `:63-71` `refresh()`: takes its lease with the 30 s lifetime; races `produce(signal)` against a
    20 s timer. On timeout it aborts the signal and throws, so `produceUnderLease`'s `finally`
    deletes the lease while the invocation is still alive. A late result never reaches the write;
    and the write's existing `WHERE EXISTS(live lease for this owner)` refuses it once the lease is
    gone or lapsed.
  - `worker/app-api.ts:58-59, 84`: `produce(signal?)` hands a refresh's signal to its clients'
    transport (the inline path passes none and keeps a fresh per-client signal, as before), so a
    timed-out refresh cancels its queued lane waits and in-flight fetches (viem combines the signal
    with its own 20 s timeout; the lane rejects on abort). `options.inspect` (tests) receives it too.
  - `app-api.ts:95`: `REFRESH_FLAG_MS` equals the refresh lease (30 s).
  - Bound achieved: the refresh takes its lease at A, at most 15 s before the copy's expiry E (it only
    runs while due). Alive invocation: the lease is released by about A + 20 s (plus the D1 delete),
    so a request after E waits at most about 20 s. Cut-off invocation: the lease lapses at A + 30 s
    < E + 30 s, so a request arriving at or after E polls for at most 30 s, inside `run()`'s 40 s, and
    then rebuilds inline: no 503 from a dead refresh lease. (Requests that arrive while the inline
    winner rebuilds wait for it as today.)
  - Tests (4, in `bootstrap-refresh-ahead.test.ts`): the dead-job worst case (lease taken 1 ms before
    expiry, produce never settles, no timeout or `finally`) stalls a request at expiry exactly 30 s
    and returns 200, while the same scenario with a 90 s refresh lease returns 503 after 40 s; with
    the invocation alive, the refresh gives up at its limit, its producer's signal is aborted with
    "Background contract verification timed out.", the lease is released, nothing is cached in the
    isolate or D1, a late result is never written, the old copy is served until its own expiry and
    the next request rebuilds inline; a write after the refresh lease has lapsed is refused ("lease
    expired"); on the real producer path a timed-out refresh's fetches all see an aborted signal and
    the lease is released.
  - Lows from the review are unchanged (owner to decide); the fix touches none of them. The 30 s
    flag also shortens the time an isolate waits before retrying after a cut-off refresh.
- Mutants: M8 refresh-ahead for 5 s copies too (killed, 2 tests); M9 no per-isolate single flight
  (killed); M10 a failed refresh extends the served copy by 15 s (killed); M11 `refresh()` waits for
  the lease (calls `run()`) instead of skipping (killed, 2 tests). M-1 fix: M12 refresh lease back
  to 90 s (killed, 2 tests); M13 timeout without aborting the producer (killed, 2 tests); M14 no
  produce limit (killed, 2 tests); M15 refresh reads ignore the signal (killed).
- Risks: (1) the background job depends on `waitUntil` keeping the invocation alive (about 30 s on
  Workers; a rebuild takes about 3.4 s). Corrected after review M-1: in `6a95a94` a cut-off refresh
  left a 90 s lease and could make verification answer 503 for up to about 90 s after expiry, which
  was worse than the pre-B5 inline rebuild. Now the refresh gives up after 20 s and its lease lapses
  after 30 s, so the worst case is a wait of up to 30 s after expiry followed by an inline rebuild; a
  refresh that times out costs one wasted (cancelled) verification;
  (2) 1.3× verification load while active; (3) the rebuild runs inside the invocation that
  triggered it, sharing that request's six-slot read limiter and background lane; (4) the stall can
  still occur when no request arrives during the last 15 s, or with `serviceErrors`.

## Expected round trips (from the code paths; to be measured by the lead)

R = one sequential browser round trip to `/api/base`; W = one wallet round trip (a few ms for an
injected wallet, about 0.3–1 s for WalletConnect or custody). "Anchored" = after any confirmed
transaction in this page session (the provider's receipt client keeps its anchor across flows until
the account changes), when every read without a block pays the receipt-anchor proof.

| Before each wallet prompt | Before | After | Saved |
|---|---|---|---|
| Not anchored | 6 R + 4 W (3 relay chain IDs, simulation, head, nonce; 3 identity checks, viem's chain check) | 2 R + 3 W (simulation beside head → nonce) | 4 R + 1 W |
| Anchored | 7 R + 4 W (simulation and baseline each prove the anchor, 2 HTTP requests per proof) | 2 R + 3 W (one shared proof, one HTTP request) | 5 R + 1 W |

At R ≈ 150–300 ms that is about 0.6–1.5 s per prompt, plus one wallet round trip. CU: about 30 CU
per prompt from the relay chain checks (3 × `eth_chainId` + attestation) and 5 CU per anchor proof
from batching.

Per flow (anchored, in addition to the per-prompt saving):
- Each confirmation: viem now polls every 400 ms instead of 1,000 ms, so the receipt is seen about
  0.3 s sooner on average (up to 0.6 s). After a watcher error the first fallback poll is at 1 s
  instead of 5 s, then every 2 s instead of 5 s.
- xiAERO stake with approval (2 prompts): 2 × (5 R + W) + 1 R (approval step) ≈ 11 R + 2 W.
- aXiAERO compounding deposit from iAERO (up to 5 prompts): 5 × (5 R + W), + 1 R per approval step,
  + 2 R for the stake receipt read-back.
- Deposit (`runDeposit`, 1 prompt): 5 R + W, + 2 R for the receipt summary.
- LIQ V3 stake with approval (2 prompts): 2 × (5 R + W) + 1 R (balance after the approvals);
  LIQ V3 claim: 5 R + W + 1 R.
- Legacy claim batches: 5 R + W per batch.

## Hand mutants

Each applied alone (at most two in a session), run against the covering tests, reverted with
`git checkout` from the commit.

| Mutant | Result |
|---|---|
| M1 skip the guard after the lock (`streamingClient.ts:49`) | killed: 9 tests (`live.test.ts` changed account/network during simulation, workflow revival; the new guard-order tests; reviewed-file hash) |
| M2 relay cache keeps any chain answer | killed: "never keeps an error or another chain" |
| M3 receipt reuse ignores the remembered receipt block | killed: "fetches and proves again after a changed receipt block" |
| M4 fallback polls at once instead of after 1 s | killed: both fallback-cadence tests |
| M5 pending prices judged with the 2 h earned limit | killed: 6 `yield-freshness` tests |
| M6 `entryReady` does not consume the step head | survived: equivalent, because `submit` also clears it before every wallet request |
| M7 step head survives a write (both clears removed) | killed: "proves the head once per approval step…" (2 proofs instead of 3) |

## Not done, and why

- B1 "as one batched request" for the recovery baseline: see B1 item 3 (it would change what the
  baseline proves). The two reads overlap the simulation instead.
- The identity check when a sender is created, and viem's own wallet `eth_chainId` before
  `eth_sendTransaction`: outside this brief, unchanged.
- B2 for the old LIQ staking (`liq.ts` stake allowance) and other single-read steps: not in scope
  or nothing to share. Simulations are not pinned to a step's block (would change the simulation's
  context).
- B4: already in Release A.

## Risks for the reviewer

1. Guard 2 removal (B1.2): the failure path now enters the lock and journal; in a double fault the
   lock/journal message wins; a guard-3 failure writes and clears a journal record (the pending
   notice can flash; a crash in that window leaves a record without a hash that needs review, as any
   guard-3 failure always could).
2. Baseline before the lock (B1.3): relies on every `createGuardedSender` caller running inside
   `walletWorkflow`. External wallet activity (another dapp, the wallet's own UI) during the extra
   simulation-length window can now fall inside the recovery search; the same was already true for
   the whole wallet-prompt window.
3. The relay chain cache covers every relay client, not only the guards (display reads,
   `readAccount`, `reviewPendingTransaction`, deployment checks). A relay outage now shows at the
   next read rather than at the chain check. Simulations still rely on a bootstrap proof up to 60 s
   old (pre-existing).
4. Header batching applies to all header reads without transactions: concurrent headers share one
   HTTP request (one failure fails both), and because viem keys batch schedulers by URL a header
   read can join a pending getter batch (≤ 10 ms).
5. Step heads (B2): the xiAERO readiness check before the first write after an allowance read uses
   the head taken before that read (about one round trip older); LIQ V3 balance, allowance and
   earned read at the verification block. Both are proven by the same anchor check.
6. Receipt reuse (B3): a reorg between the sender's proof and the read-back (≤ 60 s) is not
   re-detected at that read; the next head proof still reconciles.
7. 400 ms receipt polling roughly doubles relay requests while a confirmation is awaited (viem reads
   `eth_blockNumber` and the receipt each poll); the fallback reads every 2 s for up to an hour after
   a watcher failure.
8. L1: the ref is updated at render. A provider frame whose state update lands in the same task as
   the recovery's resolution, before React renders it, is not the one recorded; the following
   `refresh()` supersedes reads started earlier.
9. F1: the Overview protocol-yield card and the forecasts can now show an earned APY priced up to
   2 h ago (owner decision).
