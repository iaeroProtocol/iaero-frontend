# aXiAERO conversion price, profit and yield: test log (12 Nov 2026)

Owner request: show aXiAERO profit, the conversion price and the yield in % on the website.
Branch `feat/axiaero-profit-yield` on baseline `e4420b5` (the live site source). First build `1d58e77`; review fixes (M-1, M-2, history back-off) in `2b9886a` (published as Pages 3df040b8). Owner change (forecast = the Overview staking yield) in the following commit. Read-only display only: no wallet, approval, simulation or signing code changed. Nothing pushed, deployed or published; wrangler not run.

## What changed

New files:
- `config/axiaero-display.json`: vault and core addresses, vault creation block and first-compound block (with block hashes), window settings, request limits.
- `server/axiaero-history.ts`: `GET /api/axiaero/history?account=&from=&to=[&after=]`. Reads one account's aXiAERO share history from the server's Base RPC: two `eth_getLogs` filters (vault `Transfer` from / to the account), receipts for mints and burns, and an archive `previewRedeem` for shares received by transfer. Fixed vault address and topics. Range errors are split; there is a request budget (48 log requests, 400 entries). Any unexpected log order or mismatch fails the whole request. Errors never include provider text.
- `src/live/axiaero-model.ts`: integer math for cost basis, profit, price, conversion and the measured yield, plus formatting. It has no forecast math of its own.
- `src/live/axiaero-read.ts`: display reads. One pinned block per refresh (`displayReadScope` plus `verifyXiDeployment(…,'vaultCash')`). Yield window start, history fetch and caching, and a small store of the latest conversion price.
- `src/live/axiaero-view.tsx` and `src/live/axiaero.css`: the "Your aXiAERO, in numbers." card and the compact rate note. The forecast in the card is `AxiaeroForecast`, which renders the shared staking-yield estimate.
- Tests: `test/axiaero-{model,history,read,view}.test.ts`, with `test/axiaero-fixture.ts` (an in-memory chain).
- `scripts/axiaero-browser-check.mjs`: browser check against the built `dist/` on its own static server. Wallet, RPC and APIs are mocked.

Small edits:
- `src/live/iaero-yield-view.tsx`: the body of `IaeroYieldEstimate` moved, unchanged, into an exported hook `useIaeroYieldEstimate`, plus `iaeroYieldNote` for its note text. The Overview estimate renders exactly as before, and the aXiAERO card uses the same hook (+10/−3 lines).
- `worker/app-api.ts`: added the history path to `readApiPaths` and a handler (+10 lines).
- `server/base-rpc.ts`: the same route for the local server (+10 lines).
- `src/live/xiaero-view.tsx`: Earn page. The card goes below the grid, and the rate note goes under the aXiAERO balance in both layouts (+3 lines).
- `src/post-cutover.tsx`: Portfolio page (the live one). The rate note goes on the Auto-compounding row and the card goes after the positions (+2 lines).

No LIQ, legacy or Rift file was touched.

## Definitions

Notation:
- `P` = the site's current iAERO price in USDC (`boot.metrics.market`: `iaeroPriceUsdcWad`, else AERO price × peg). It uses the same freshness, block and coverage rules as the existing iAERO forecast; it expires after 120 s.
- 1 xiAERO = 1 staked iAERO. USDC is counted at $1.

**Conversion price**
- `(x, u) = previewRedeem(1e18)` at the snapshot block. The card shows "1 aXiAERO = x xiAERO".
- `+ u USDC` is shown when `u ≥ 0.0001` USDC per share; a smaller amount is listed only in the details.
- USD value = `x·P + u`.

**Profit** (average cost, two parts: xiAERO and USDC). History runs from vault creation block 53536024 to the snapshot block.
- Wrap to the wallet (any sender): basis += (xiAERO wrapped, USDC contributed in that transaction).
- Transfer in: basis += `previewRedeem(shares)` at the end of that block.
- Redeem of `k` of `S` held shares: removed = basis·k/S per part (all of it when `k = S`). Realized += (xiAERO + usdcCredit received) − removed.
- Transfer out: removes basis·k/S. Nothing is realized.
- Unrealized = `previewRedeem(balance)` − basis, per part. Total = Δxi·P + Δusdc. Realized is shown after any redemption.
- The history must reproduce `balanceOf(wallet)` at the snapshot block exactly, at the same block hash. Otherwise the card shows "Unavailable … No partial figure is shown."
- The history is re-read at most every 2 minutes, at once on a balance change or a confirmed transaction, and extended from the last block with a block-hash anchor.
- A complete earlier result is kept for at most 5 minutes during an outage, labelled "Refresh delayed". It is never kept after a balance change or a confirmed transaction.

**Measured yield** (past result; revised after review M-1; labelled "Measured · …")
- `V = x·P + u` per share, using the CURRENT `P` at both ends, so iAERO price moves are excluded.
- Each weekly funding streams over `rewardsDuration` = 3 days, so any window shorter than 7 days sits inside a stream; annualising it would overstate the yield about 2.3–2.5×. An annual rate is therefore only produced over a full 7-day window (`realizedYield` refuses anything shorter).
- Until 7 days after the first compound (block 56266592, 12 Nov 00:34:54 UTC, so until 19 Nov 00:34:54 UTC): "Measured · growth per share since 12 Nov, not annualized", shown as `V_now / V_firstCompound − 1` (e.g. "+0.026%").
- From then on: "Measured · realized aXiAERO APY, last 7 days" = `(V_now / V_start)^(365 d / window) − 1`. `V_start` is taken at the last block at or before now − 7 days, so the window is between 7 days and 7 days + 900 s. (`blockAtOrBefore` stops within 120 s of the target when it can, but accepts a start up to 900 s early, and a cached start is reused while the window stays within 7 days + 900 s.)
- Before the first compound: "Not enough history yet".

**Estimated APY · forecast (same as Overview’s Estimated iAERO APY)** (owner decision, 12 Nov; replaces the M-2 `totalNotified` forecast; label and caveat reworded in the carry onto the LIQ release, review Lows 4 and 5)
- It is the Overview's "Estimated iAERO APY · forecast" itself, reused, not re-derived. The aXiAERO card calls `useIaeroYieldEstimate(data, unknown)`, which is the same hook `IaeroYieldEstimate` now uses. It shares:
  - the `/api/protocol-yield` report (`useProtocolYield`);
  - the public bootstrap read (`public-iaero-yield-basis`);
  - `selectIaeroYieldEstimate` / `observedIaeroYield` and `selectYieldBootstrap`;
  - the module-level saved estimate, with its original expiry;
  - the freshness rules, and the unavailable and "Refresh delayed" states and texts.
- Calculation, unchanged from Overview: (80% staker share of the income earned by position #1584 across all observed chains) ÷ (verified xiAERO global stake × current iAERO market price), compounded over the observed period N: (1 + r)^(365/N) − 1.
- Label: "Estimated APY · forecast (same as Overview’s Estimated iAERO APY)". Notes: the shared status note (`iaeroYieldNote`), then "aXiAERO compounds automatically, so its compounding applies. Rewards may still await claim, conversion and distribution; costs reduce the payout." The second sentence is Overview's own caveat, verbatim. (In `a13e719` the label was "(same as the staking yield)" and the note ended "before swap costs".) It appears first in the yield panel. The measured figure follows below it, labelled "Measured · …".
- Removed: the `totalNotified`-based forecast, the snapshot's core reads (`totalSupply`, `totalNotified`), and the 7-days-back `totalNotified` archive read.
- The 7-day start-block search stays only for the measured "last 7 days" APY. It is needed from 19 Nov; until then no 7-day read is made at all. Its low bound is now the verified first-compound block (200 ms blocks only), so the core creation anchor was removed from the config.

**History back-off** (lead-raised Medium)
- A failed history read backs off per wallet for the session: 10 minutes, then 20, 40, and 60 (the cap).
- During a back-off no history request is sent. The card keeps a complete earlier result for up to 5 minutes; otherwise it shows "Your aXiAERO history is unavailable. Next attempt after HH:MM UTC."
- A newly confirmed transaction allows one attempt inside the back-off.
- These are retried at the next poll with no back-off: a block the server does not serve yet (the server now answers 425 before any `eth_getLogs`), and a tip-hash disagreement on an anchored extension.
- A cached history is only extended (`from = last block + 1`, `after = its hash`). Only a 409 (the anchor is no longer canonical) leads to a full re-read while an extension is possible. An extension that fails or does not reproduce the balance backs off; nothing re-scans the full range on each poll.
- If the read provider is behind the cached block, the cached result is kept and nothing is re-read.

## Results

- Unit tests (`npx vitest run --maxWorkers=2`): baseline 74 files / 1289 tests. After `1d58e77`: 78 / 1361. After `2b9886a`: 78 / 1368. After the owner change: 78 files / 1368 tests, all passing.
  - The 79 aXiAERO tests are: model 18, history server and route 24, client reads and back-off 20, display 17.
  - New tests show the card's forecast equals Overview's `IaeroYieldEstimate` (figure and note) for the same inputs: available, four unavailable inputs, retained ("Refresh delayed") and expired.
  - Further tests check that the `totalNotified` / `rewardRate` forecast code is gone and that the snapshot reads only the vault.
- Typecheck and `npm run build`: PASS.
- `npm run build:pages` (allowed by the lead for this round; local bundling only): PASS. It ran `wrangler deploy --dry-run` with no bindings, uploaded nothing, and reported `PAGES_BUILD_COMPLETE`, 105 files, `published:false`.
- Read-only live check on real data (public RPC `base-rpc.publicnode.com` only; script kept outside the repo; 754 calls because that node limits log ranges to 50,000 blocks). It ran the real reader and cost-basis code to block 56451062 for 5 real holders plus 1 empty address:
  - In all 6 cases the history reproduced `balanceOf` exactly.
  - The cases covered a wrap with a USDC contribution, two transfers in from the pool, a wrap then transfer out, a pool account (transfer in then two out), and 3 wraps.
  - previewRedeem(1e18): 1.000260 xiAERO + 2 raw USDC units now, against 1.000011 at the first compound.
- Read-only discovery:
  - The vault runtime first appears at block **53536024** (binary search of `eth_getCode` on mainnet.base.org); its keccak equals the configured vault code hash.
  - The keeper's `deployBlock` 53473982 is earlier and is not the vault's creation block.
  - The first `Compounded` event is at block 56266592.
- Browser (Chrome, mocked wallet, RPC and APIs; built `dist/` served by the script itself; 7/7 PASS after the owner change). Historical share values are redirected inside the mock so the first compound returns older values.
  - Visitor: conversion and USD value.
  - Visitor forecast: "Estimated APY · forecast (same as the staking yield) **7.55%**", shown before the measured figure. **Overview shows 7.55%** for the same mocked report (5,000 USDC income over 7 days, 80% to stakers, fixture xiAERO total, iAERO price 0.608), and the script's own calculation also gives 7.55%.
  - Visitor measured figure: "Measured · growth per share since 12 Nov, not annualized +0.043%".
  - Connected: +$0.80 profit split into xiAERO and USDC; exactly one history read, from the deployment block; rate note on the aXiAERO row.
  - Earn at 1440, 390 and 320 px with no horizontal overflow. The calculation details name the Overview staking yield and do not mention `rewardRate` or `totalNotified`.
  - Portfolio at 390, 320 and 1440 px.
  - A balance the history cannot reproduce shows "Unavailable" and backs off: no history request during the next 31 s poll window.
  - No page errors, external requests or wallet transactions.
  - Screenshots: `artifacts/axiaero-browser/*.png` (gitignored).
- Existing browser checks on the same build: `post-cutover-browser-check` 21/21 PASS. `xiaero-browser-check` fails before reaching any aXiAERO code: it clicks a nav link "Earn" that the post-cutover nav (unchanged, "Stake & claim") no longer has, so the script is outdated.

## Open questions

1. Provider range for `eth_getLogs`. The lead confirmed (12 Nov, paid Alchemy key) that the full 2.92M-block vault range with Transfer topic filters works without a range error.
2. RPC cost. Each connected wallet makes 2 `eth_getLogs` per history refresh (at most every 2 min, anchored extensions), plus receipts on the first read. Failed reads now back off (10 min doubling to 1 h).
3. The card's forecast adds a second poller of `/api/protocol-yield` and `/api/contracts` on Earn and Portfolio. This is the same as the Overview estimate does on its own page.
4. From 19 Nov, each measured 7-day window start costs about 1–2 header reads (200 ms blocks from the first compound on) plus one archive call, cached for 15 minutes.
5. The existing "Funded staking APR" (`fundedXiYield` → `streamingApr`) annualises `rewardRate` over a year, the ~2.3× trap. It is only rendered by `PortfolioDashboard`, which the live `App.tsx` does not use. It was not changed here.
6. `PortfolioDashboard` (not rendered by the live App) was left unchanged; the live Portfolio is `PostCutoverPortfolio`.
7. The reviewer's other Lows (1, 3, 4, 6–11) are left for the owner, as instructed.

## Carry onto the live LIQ release (12 Nov 2026, evening)

Repo `~/Developer/iAero/runs/2026-11-12/axiaero-on-liq` (new, unrelated history; nothing pushed, deployed or published; `wrangler` used only through `build:pages`, which runs `wrangler deploy --dry-run`).

**Bases**
- `3802d1c`: the LIQ V3 release source (Pages 6459ec7a, binding `12e5700f…`), copied from `deployment-packages/LIQ_V3_EXECUTED_20261112_12e5700f/frontend`. 482 files, each equal to `FINAL_FRONTEND_SOURCE_MANIFEST.json` and to `CURATED_FRONTEND_SOURCE_MANIFEST.json`. With the manifest's 174 skipped `.local-vite-cache-post-cutover/` entries added back, the commit's tree recomputes the binding `12e5700f…` exactly.
- 6459ec7a is no longer live. Pages **06d31b41** (LIQ wallet-latency and APY repair, source `f5adba72…`) replaced it at 17:48 UTC (`deployment-packages/LIQ_V3_LATENCY_APY_FIX_20261112_f5adba72`). Its record says "a13 display work must merge current LIQ/APY repair before publication". So `8a40677` adds that source on top: 485 files, equal to its `SOURCE_MANIFEST.json`, binding `f5adba72…` recomputed exactly. It changes only `server/yield-engine.ts`, `src/protocol/liq-v3-deployment.ts` and three new tests/fixtures.

**Branches**
- `on-live-f5adba72` (**the publish candidate**): `3802d1c` → `8a40677` → carry `e2960b8` → Lows `eaf0a17` → this log entry.
- `on-12e5700f-superseded`: `3802d1c` → carry `6a6d541` → Lows `32844ec`. Built as the brief asked, but publishing it would undo the 06d31b41 repair.

**Carry of `a13e719`.** `git diff 2b9886a a13e719` applied with no conflict. All 11 files it touches are byte-equal in `2b9886a`, in 12e5700f and in f5adba72. The LIQ merge edited `server/base-rpc.ts`, `src/live/xiaero-view.tsx`, `src/post-cutover.tsx` and `worker/app-api.ts`, not these files. The Overview inputs (`protocol-yield-view.tsx`, `use-protocol-yield.ts`, `iaero-yield.ts`) are unchanged by LIQ and by the repair.

**Owner-accepted Lows from the `a13e719` review**
- 5, label: "Estimated APY · forecast (same as Overview’s Estimated iAERO APY)". The note's first sentence ("The same estimate as the iAERO staking yield on Overview.") is dropped, because the label now says it. The details say "Overview’s Estimated iAERO APY".
- 4, caveat: "aXiAERO compounds automatically, so its compounding applies. Rewards may still await claim, conversion and distribution; costs reduce the payout." The second sentence is Overview's own, verbatim; a unit test checks it in both places. The details no longer say "swap costs are not included".
- 3: `.axi-measured>strong{color:var(--blue)}` and `.axi-measured.axi-measured-pending>strong{font-size:15px;color:var(--ink)}`. A figure takes the rate colour (as `.axi-rate`); Reading/Unavailable/Not enough history take the quiet style (as `.axi-quiet`). It keeps the secondary 16 px size, so the forecast stays the headline.
- 6: the `iaero-yield-view.tsx` comment now names the live consumers, Overview and the aXiAERO card (Stake & claim, Portfolio).
- 7: "+ 2 minutes" became "+ 900 s" above.
- Not changed (accepted): duplicate polling on Earn/Portfolio, the hidden Earn route's polling, and the two writers of `savedEstimate`.

**Results**
- `npm ci`: 382 packages, as the LIQ install. Node 26.12.1.
- `npm run typecheck`: PASS on both branches.
- `npx vitest run --maxWorkers=2`:
  - `on-live-f5adba72` @ `eaf0a17`: **85 files / 1438 tests, all pass**. The f5adba72 record has 85 / 1437; +1 is the new styling test.
  - `on-12e5700f-superseded`: 83 / 1420. The carry alone was 83 / 1419, equal to LIQ's FRONTEND_FINAL_TESTS.log.
  - aXiAERO tests: 80 (model 18, history 24, read 20, view 18).
- `npm run build:pages` @ `eaf0a17`: `PAGES_BUILD_COMPLETE`, 107 files, `published:false`. The release path check passed: no `/Users/`, `/private/` or user-name strings in the artifact.
- Determinism: `8a40677`, rebuilt in a separate worktree with `IAERO_RELEASE_COMMIT=none`, gives **107/107 files byte-identical** to the published 06d31b41 artifact.
- Against live 06d31b41: 97 files identical, 10 differ:
  - `index.html`: only the three re-hashed entry names.
  - `frontend-config.json`: `sourceCommit` is now the git HEAD at build time; live has `null`.
  - `_worker.js`: only the embedded `config/axiaero-display.json` (`coreCreation` removed, notes updated).
  - `components-*.css`: only the new `.axi-estimate` and `.axi-measured` rules.
  - `components-*.js`: the aXiAERO card and the shared estimate hook.
  - `index`, `deposit-view`, `liq-view`, `rift-view` and `sweep-view` chunks: identical except the re-hashed chunk names they import.
  - The `client-*.js` and `deposit-*.js` chunks of the repair are unchanged.
- The superseded branch against 6459ec7a: the same 10 files.
- Browser (`scripts/axiaero-browser-check.mjs`, built `dist/` on its own local server, everything mocked): **7/7 PASS**.
  - The card shows 7.55%, Overview shows 7.55%, and the script expects 7.55%.
  - The new label and caveat are shown, and "staking yield" and "swap costs" are gone.
  - The measured figure has the forecast's rate colour.
  - No page errors, external requests or wallet transactions.

## Outside review fixes: BSX1112-L02 and I04 (lead, 13 Nov 2026)

- **Outside review (Corrovera, sealed 12 Nov 21:22 UTC) of f5f648b:** no Medium or higher.
  - Owner, 13 Nov ("agreed"): fix L02 and I04 for the next website release. Accept I05 (long histories show
    Unavailable).
- **Base: f5f648b.** The live site has moved on to Pages a4b2e7e8 (the LIQ workstream's Overview read repair, parent
  f5f648b). Its 19 changed files include none of the files below, so this commit applies to its source as it stands.
  The next site release must be built on that source plus this commit.
- **L02, profit after shares leave the wallet and come back** (`src/live/axiaero-model.ts`, `axiaero-view.tsx`):
  - `costBasis` now also returns `transfersIn` (shares received by transfer) and `returned` (shares came back from an
    address this wallet earlier sent shares to; matched case-insensitively; a redemption is not a send). `profitView`
    passes both through.
  - The arithmetic is unchanged.
  - The profit panel adds one line:
    - when shares came back: they count from their value when they came back, so growth earned while away is not
      included;
    - for any other transfer in: shares received by transfer count from their value when they arrived.
  - The explanation in the card's details says the same.
- **I04, an empty vault** (`src/live/axiaero-read.ts`): `previewRedeem(1e18)` answering (0, 0) makes the snapshot read
  fail with "the vault has no shares", so the card shows Unavailable instead of "1 aXiAERO = 0.000000 xiAERO". A price
  with only its USDC part zero is still shown.
- **Tests** (vitest `--maxWorkers=2`): tsc clean; **85 files, 1,441 tests** (+3).
  - The model test reproduces the reviewer's case: unrealized $0.00 with `returned: true`.
  - The view test covers the three panel cases.
  - The read test covers the zero-supply case.
- Not built or published. The owner publishes the next release.
