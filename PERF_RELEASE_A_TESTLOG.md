# Release A: website speed (reads, relay lanes, worker caches)

Branch `perf-a`, starting at `9b9dfa1` (live Pages a4b2e7e8 plus the aXiAERO card fix).
Scope: the read paths, the `/api/base` relay and the worker caches. Not in scope (Release B):
the sender steps before the wallet prompt, receipt polling, the extra block proof per read after a
transaction, and reads by `blockHash` / `requireCanonical`.

## Results

| Check | Result |
|---|---|
| `npx tsc --noEmit` | pass |
| `npx vitest run --maxWorkers=2` | 95 files, 1,616 tests, all pass (was 88 files, 1,506 tests) |
| `npm run build:pages` | `PAGES_BUILD_COMPLETE`, 107 files, release path check passed, `published:false` |
| Hand mutants (2) | both killed: ignoring the aggregate check results (10 tests fail); serving cached code for an earlier block (2 tests fail) |

No network, RPC, Keychain, `.env`, Cloudflare or GitHub access. No anvil. Vitest ran with
`--maxWorkers=2`.

New tests (110): `read-lanes` 13, `app-read-caches` 12, `xiaero-multicall` 28, `code-cache` 14,
`axiaero-shared-frame` 13, `display-retention` 19, `retained-read-hold` 5, and 6 more in
`current-positions-read`.

Changed existing tests (intended behaviour changes only), in `current-positions-read.test.ts`:
- "bounds code fanout to four" now expects all seven frame runtimes in one round (item 4).
- "does not turn a zero share balance into a preview request" now allows the one
  `previewRedeem(1e18)` in the aggregate (item 5) and still refuses any account preview.
- The fixture answers `previewRedeem(1e18)` without the held-preview gate, so the "held preview"
  test still holds only the account's own preview.

## 1. Relay lanes (owner decision)

- `server/read-rpc-fetch.ts:20-24, 34`: new options `alchemyCuPerSecond` / `alchemyBurstCu`
  (defaults 100 / 400). Rate R costs 1000/R ms per CU; burst B is B×1000/R ms. The defaults give
  exactly the previous 10 ms per CU and 4,000 ms (the existing tests pass unchanged). Invalid rates
  throw at creation.
- `worker/app-api.ts:23-38`: `INTERACTIVE_LANE` 300 CU/s + 1,200-CU burst for `/api/base`
  (display relay and simulations). `BACKGROUND_LANE` 100 / 400 for bootstrap verification,
  `/api/liq-yield` (through `liqYieldReadFetch`) and `/api/axiaero/history`. Each lane has its own
  module-level reservation map, keyed per RPC source as before; each invocation gets a fresh queue.
  `maxQueueMs` 15 s, the 429/5xx retries with Retry-After and back-off, and the method allowlist are
  unchanged (shared code path; tested on both lanes).
- Safety: only numeric reservations cross invocations, as before. A background verification can no
  longer queue a visitor's display read.

## 2. Worker caches (B1)

- `worker/app-api.ts:40-50, 63-92, 113-135`; `worker/pages.ts:57-60`.
- Module-level `isolateReadCaches` holds completed, verified values only: the bootstrap
  (`{expiresAt,value}`), the `/api/liq-yield` value (`{at,value}`) and the reward valuations
  (`{at,value}`). No promise, queue, `Response` or other I/O object is ever stored (tested by walking
  the store for thenables and I/O objects, also while another invocation's verification is held).
  Each invocation keeps its own `pending` promise; a concurrent invocation runs its own verification
  (through the D1 lease as before) instead of awaiting another request's promise.
- Validity rules are exactly the old ones: bootstrap `expiresAt = min(now, verifiedAt) +
  bootstrapLifetime` (60 s, or 5 s with service errors), never renewed by a hit; liq-yield 60 s
  counted from the start of the computation, failures not kept; reward values 60 s, 1,024 entries.
  Behavioural difference: these caches now actually hit across requests (before, `createAppReadApi`
  was rebuilt per request, so they never did). A reward valuation that came back `unavailable` is a
  completed value and is kept for 60 s, which is what the original rule said.
- `bootstrapCacheKey` (SHA-256 over ~150 KB) is computed once per isolate and memoised by the
  configured URLs. The memo lives in a module-private `WeakMap`, so the store object never holds the
  credential-bearing URLs. Another identity (other URLs) clears the stored values.
- Tests without `caches` keep a per-instance store (old behaviour), so existing tests are unaffected.
- Not done: the optional refresh-ahead in `waitUntil`. A refresh through the D1 cache returns the
  same cached proof (same `verifiedAt`, same deadline) until it expires, so refreshing early would
  only add D1 reads unless it bypassed the D1 cache, which changes the shared-lease design. Left out.

## 3. xiAERO checks through Multicall3

- New `src/live/proven-multicall.ts`. `proveMulticall` hashes the Multicall3 runtime at the exact
  block (same address and hash as `protocol-yield.json` `readBatch` and the LIQ deployment checks).
  `provenMulticall` sends one `aggregate3` through viem's explicit `client.multicall` with
  `multicallAddress` and `allowFailure:true` (never the client's automatic batching, which is off on
  the receipt client). Each member is decoded with its own ABI exactly as `readContract` would.
  It returns "unavailable" (callers use their original direct reads, which check the same facts) when
  the code is unproven, the aggregate throws or is malformed, or every member failed (which cannot be
  told apart from an aggregate-level failure). One getter is never aggregated.
- `xiaero-client.ts:75-85` `verifyXiParts`: all runtime codes at once (plus the Multicall3 proof
  beside them), then the getters as one aggregate, then the unchanged block-hash recheck. A failed
  member or a wrong value throws the same `Staking contract links could not be verified`. Fallback =
  the original `mapReadBatches` direct reads.
- `xiaero-client.ts:91-95` `verifyXiDeployment` and `liq-v3-deployment.ts:24-28` `snapshot`: chain ID
  and head block in parallel (`Promise.allSettled`), the chain judged first with the same error
  precedence (a chain failure or a wrong chain wins; the block is never used).
- `xiaero-client.ts:145-151` `readXiSnapshot`: the 14 getters and the legacy pair (which never
  depended on them) as one aggregate; a failed member stays `undefined` as before. The
  `previewRedeem(shares)` and the block recheck are unchanged.
- `xiaero-client.ts:192-199` `reviewXi` compounding previews: one aggregate; a failed preview throws
  (fallback path throws the original error), types are checked.
- `xiaero-client.ts:238-274` `entryReady`: pause flags, principal and the compounding quote read
  together, then judged in the original order with the original messages; final block recheck kept.
  A principal that cannot be read throws the original error on the fallback path and
  "The available balance could not be read…" on the aggregate path (both stop before any prompt).
- Equivalence: the same getters, the same expected values, the same pinned block, the same final
  header check. The only difference is `msg.sender` (Multicall3 instead of no sender) for view
  getters; see "Risks" below.

## 4. Session code cache

- `src/live/read-http-fetch.ts:26-64, 66-81`; `client.ts:25` passes `sessionCodeCache`.
- Cached per address with the first-seen block. Served for the same or a later block, or for
  `latest`/`pending`. Never served for an earlier block, another tag, a block hash or another chain.
  Never stored: `0x`, `0xef01…` (EIP-7702 designator, any case), malformed code, a block before
  `CODE_STABLE_FROM` (12,000,000, after Base Ecotone), tag-only requests, or any chain other than
  8453 (the transport's configured chain). Conflicting answers for one address drop the entry.
  Bounded to 128 entries.
- Rationale (also in the code comment): since EIP-6780 (Cancun; on Base from Ecotone, 2024-03-14),
  SELFDESTRUCT removes code only in the creating transaction, so non-empty code at an address is
  identical at every later block. Callers still compare `keccak256(code)` with the configured hash on
  every check (tested: a cached code that does not match the deployment still fails).
- `current-positions-read.ts:81` and `verifyXiParts`: all codes a function needs in one round instead
  of groups of four (the transport still splits JSON-RPC batches of four into parallel requests).

## 5. One shared position read

- `current-positions-read.ts:112`: `previewRedeem(1e18)` joins the one aggregate when the vault code
  is proven. `:180`: the final result (never the progress publication) carries `axiaero` =
  `{perShare, shares, receipts, usdc}` only when the vault and USDC proofs hold (the facts of
  `verifyXiDeployment(…,'vaultCash')`: iAERO, core, vault and USDC runtimes; core and vault links;
  18/18/6 decimals).
- `axiaero-read.ts:58-66` `axiSnapshotFromPositions`: the card's snapshot from that frame, with the
  frame's own block number, block hash (rechecked after every value), timestamp and `at`. Same rules
  as `readAxiaeroSnapshot`: invalid or `(0,0)` conversion price throws the same errors; an incomplete
  account becomes `accountError`, never a partial account.
- `axiaero-read.ts:229-240` `loadAxiaeroInsightFromPositions`: profit through the unchanged
  `readAxiaeroProfit`, which still requires the history to end at the snapshot's block hash and to
  reproduce its share balance. Tested: the `to` block is the frame's, a different end hash is refused
  ("read at a different block"), a non-reproducing history is refused.
- `axiaero-view.tsx:126-135` `axiaeroSource`: `shared` when the provider's matching frame (account,
  network, wallet generation, last confirmation, deployment) carries the facts; `pending` while the
  provider is reading; otherwise `own` (the card's own snapshot read, now cheaper via items 3 and 4).
- `xiaero-view.tsx:71-80, 104-127, 145`: on provider-managed pages XiaeroEarn shows the shared
  frame (as `useXiPosition` does) and runs no own display read or own 30 s poll. A resolved earlier
  request hides the frame on screen until a newer one arrives (`visibleSharedXi`), replacing the old
  `invalidateDisplay`. `reviewXi`, `executeXi` and every pre-transaction check are unchanged and
  still read for themselves. Unmanaged (Legacy page with a retained window) keeps the old own read.

## 6. Fewer background reads

- Page change (`provider.tsx:253-257`, `display-retention.ts` `pageRefreshNeeded`): no new read when
  a matching current frame (same account, network, wallet generation, confirmation) completed or is in
  flight and started under 15 s ago. Portfolio needs a completed read that included its legacy-LIQ
  summary; Legacy always reads; a Legacy read forgets the completed mark (`provider.tsx:62`) because
  it clears the current frame.
- 30 s poll (`provider.tsx:182-189`): deferred while `sending` or any wallet workflow
  (`walletWorkflowActive()`, which covers provider and xiAERO flows); when the workflow ends, one
  refresh runs unless a flow already started one.
- `use-retained-read.ts:5-8, 48, 55-56`: new opt-in `hold` option. While held, polls, revision kicks,
  retries and visibility wake-ups are deferred; on release one deferred read runs. Default behaviour
  is unchanged. AxiaeroInsight holds while a workflow runs or the shared frame is pending, and polls
  for itself only in `own` mode.
- AxiaeroInsight shows a reading only under the confirmation it was loaded for
  (`axiaero-view.tsx:137-141` `visibleInsight`); after a confirmation it says "Reading…" until a newer
  read lands. Before, the pre-transaction figures stayed on screen while the card reloaded; with the
  workflow hold that window would have grown, so it is now closed.
- `iaero-yield-view.tsx:12-13, 25`: the yield estimate holds its own `/api/contracts` poll while the
  provider's bootstrap copy is under 35 s old (`bootReadAt`, set when the provider receives it); if
  the provider's read stalls, the card's independent read resumes. Selection logic unchanged.

## 7. Bugs B4 and B5

B4. What `confirmedHashes` protects: its last entry is the display epoch. Every shared position read
and wallet preview records it (`confirmation`) and is shown only while it is still
`confirmedHashes.at(-1)` (`current-position-state.ts:8`, `wallet-display.ts:42`); a confirmed
transaction appends a hash, so every balance read before it disappears at once. `guarded()` reset
the list to `[]` at the start of every provider flow so the transaction dialog would list only that
flow's receipts. That reset changed the epoch without any new transaction, so after an earlier
confirmation every valid display vanished at the start of the next flow.
Fix (`display-retention.ts:8-22`, `provider.tsx:294, 305`, `types.ts:21-25`, `views.tsx:88`):
the two roles are split. `confirmedHashes` only ever grows within an account scope (capped at the
last 32, newest last), so the epoch moves only on a confirmation. A new `flowConfirmedHashes` holds
the current flow's receipts for the dialog and is the list `guarded()` resets. `recordConfirmation`
appends to both and clears the wallet preview and the legacy-LIQ row. `clearAccount` still resets
both with the account. Pre-transaction balances are never shown after a confirmation: the epoch
still advances on every confirmation and in-flight reads are still cancelled by `confirmedRevision`.

B5 (`provider.tsx:69-72, 112-126, 166-171`, `display-retention.ts:24-31`): refreshes no longer
blank `liqPosition`. The last good row stays until a newer read replaces it, the account changes,
a transaction is confirmed, the proof is lost (`liqStakingReady` false), a non-transient read
failure, or 120 s after the older of its read time and block time (a timer clears it). A transient
outage keeps it until that deadline, as the current-position read does. Its read now starts beside
the current frame instead of after it; an account-scope failure still reaches the refresh error as
before.

## Expected round trips and CU (from the code paths; to be measured by the lead)

Units: sequential browser round trips (RT) to `/api/base`; Alchemy CU with eth_call 26, eth_getCode
20, eth_getBlockByNumber 20, eth_chainId 5, plus 5 CU for the relay's chain attestation per HTTP
request. "Warm" = code already in the session cache.

| Read | Before RT / CU | After RT / CU |
|---|---|---|
| Shared current-position read (Overview, Stake & claim, Portfolio) | 7 / ~300 | 6 / ~300 cold; 5 / ~150 warm |
| XiaeroEarn display read (per load and every 30 s) | 11 / ~400 | 0 (uses the shared read) |
| aXiAERO card snapshot, connected on a managed page | 10 / ~350 | 0 (uses the shared frame) |
| aXiAERO card snapshot, own read (disconnected) | 10 / ~350 | 7 / ~280 cold; 6 / ~180 warm |
| `reviewXi` stake (entry) | 15 / ~1,250 | 8 / ~370 cold; 7 / ~200 warm |
| `entryReady`, per approval or stake step | 4 (5 compounding) / ~110 (~195) | 3 / ~80 |
| `verifyXiDeployment('entry')` alone | 11 / ~790 | 4 / ~260 cold; 3 / ~90 warm |

Per page, connected, Stake & claim: before about 1,050 CU in the first seconds (shared read +
XiaeroEarn + card), above the old 400-CU burst on a lane shared with bootstrap verification, so
calls queued at 10 ms per CU (consistent with the measured 250–1,000 ms per call). After: about
300 CU cold or 150 warm, inside the new 1,200-CU interactive burst. Every 30 s: before about
1,050 CU plus a second `/api/contracts`; after about 150 CU. Overview: before ~300 CU (7 RT), after
~150 CU (5 RT) warm. `/api/contracts`: before a 150 KB SHA-256 and a D1 read per request; after an
in-memory hit for up to 60 s per isolate.

## Risks for the reviewer

1. `msg.sender` in aggregated getters is Multicall3 instead of no sender. All aggregated functions
   are views (`paused`, `balanceOf`, `previewWrap`, `previewWrapUSDC`, link getters). The vault
   source is not in this workspace, so sender-independence of `previewWrap`/`previewWrapUSDC` was
   not confirmed by reading the contract; display paths already read the vault previews through
   Multicall3 (`displayReadScope`'s reader). The wrap transaction itself keeps its minimum-shares
   and maximum-USDC arguments and its own simulation.
2. "Every member failed" is treated as an unavailable aggregator and falls back to direct reads.
3. `CODE_STABLE_FROM` is a conservative round number after Base Ecotone, not the exact activation
   block. The cache also serves `latest`/`pending` from a first-seen block.
4. The worker's cached bootstrap object is shared by reference across requests; nothing in the
   request paths mutates it (checked: only spreads), but a future mutation would leak across
   requests.
5. `recordConfirmation` clears the legacy-LIQ row on any confirmation (including xiAERO); this is
   conservative and costs one read on Portfolio.
6. The page-change skip also skips when a matching read is in flight; if that read then fails, the
   page waits for the next poll (≤30 s) instead of retrying at once.
