# iAERO App (`app.iaero.finance`)

Production frontend, Pages API Worker, and scheduled protocol-history recorder for **iAERO** — liquid Aero (`iAERO`), USDC-earning staked iAERO (`xiAERO`), auto-compounding `aXiAERO`, USDC-earning `LIQ` staking, permanent-lock deposits (`AeroStakeDeposit`), Rift cross-chain buy routes, and live multi-chain protocol yield reporting.

- **Live App:** https://app.iaero.finance
- **Documentation:** https://docs.iaero.finance
- **Multi-Chain Token Sweeper:** https://sweeper.iaero.finance

## Live Protocol Contracts (Base Mainnet, Chain ID 8453)

All contract addresses and code hashes are verified on-chain at finalized Base blocks against the repo manifests (`config/` and `public/`):

| Component | Address | Config Manifest |
| --- | --- | --- |
| `iAERO` token | `0x81034Fb34009115F215f5d5F564AAc9FfA46a1Dc` | `config/base.registry.json` |
| `LIQ` token | `0x7ee8964160126081cebC443a42482E95e393e6A8` | `config/base.registry.json` |
| `xiAERO` staking core | `0x44D8172b95a208082327f58c5b42269d48a34847` | `public/xiaero-config.json` |
| `aXiAERO` compounding vault | `0xa00FeB9AA79612f380D523894321F52AD34EB416` | `public/xiaero-config.json` |
| `xiAERO` revenue converter | `0xA397Ad9f43967b9AE7Ab54E2dDf61CF8c5585bd8` | `public/xiaero-config.json` |
| `LIQ` USDC staking core | `0xb72e2d351ad60b97542227ccf58cf9846d1866d1` | `public/liq-v3-config.json` |
| `LIQ` converter (v4) | `0xa3181187893a54966e0d14ffbae63d7a16edd88a` | `public/liq-v3-config.json` |
| `AeroStakeDeposit` | `0xc9B2D05873a3c49a4142a04a2DCBda81aCC2570D` | `config/aero-deposit.json` |
| Protocol veNFT Vault | `0xA21cA21973681bB68A42B8387E86cA7c144D2de2` | `config/aero-deposit.json` |
| Legacy `stiAERO` (claim / unstake) | `0x72C135B8eEBC57A3823f0920233e1A90FF4D683D` | `config/base.registry.json` |
| Legacy Auto-USDC Vault (withdraw) | `0xFE5c929677D97723dc822C86c93c7e2D1B59c774` | `config/base.registry.json` |
| Legacy `LIQ` distributor (claim / unstake) | `0xb81efc6be6622Bf4086566210a6aD134cd0CDdA4` | `config/base.registry.json` |

## App Routes & Features

- **`/` (`/overview`) — Stake & Overview:** Stake `iAERO` into `xiAERO` (USDC rewards, 7-day unlock) or `aXiAERO` (auto-compounding `xiAERO`), view protocol TVL, `iAERO` peg, live 7-day gross & staker net APY/APR, and realised USDC receipts.
- **`/liq` — LIQ Staking:** Stake `LIQ` into the active USDC-earning staking core (7-day lock) and manage pending unlocks or claimable USDC.
- **`/deposit` — Deposit AERO / Aero Stake NFTs:** Permanently lock new `AERO` or existing Aero stake NFTs via `AeroStakeDeposit` (`0xc9B2...570D`) with on-chain pre-flight verification, refusal-table checks (`config/aero-deposit.reasons.v4.json`), and LIQ slippage protection. Legacy Aerodrome AERO is directed to the official upgrade page.
- **`/get` — Get iAERO:** Cross-chain acquisition via Rift (EVM, Bitcoin, HyperCore) with client-side recovery backup/import, plus Base swap routing.
- **`/portfolio` — Portfolio:** Unified read-only summary of wallet balances, `xiAERO` / `aXiAERO` / `LIQ` staking positions, and legacy balances.
- **`/legacy` — Legacy Positions:** Claim remaining original-token rewards and withdraw from legacy `stiAERO`, legacy Auto-USDC Vault, and legacy `LIQ` staking, plus in-app reward sweepers.

## Yield & Realised Rewards Reporting

- **Protocol Yield (`worker/index.ts`, `config/protocol-yield.json`):** A dedicated Cloudflare Worker runs every 5 minutes and records finalized voting rewards for protocol position `#1584` across **7 active Aero chains** — **Base (`8453`), Ethereum (`1`), OP Mainnet (`10`), Arbitrum One (`42161`), Robinhood Chain (`4663`), Ink (`57073`), and Elysium (`99901`)** — into Cloudflare D1 (`YIELD_DB`).
- **APY / APR Basis (`earned-token-growth-v3-iaero-window-end`):** 7-day earned reward growth valued via DefiLlama and on-chain Aero pool prices over window-end `iAERO` market value. Reports both protocol gross APY/APR and `xiAERO` stakers' 80% net APY/APR (over staked `iAERO`), while `LIQ` USDC staking APR reflects the 8% protocol revenue share over staked `LIQ` market value.
- **Realised Staking USDC (`config/realised-rewards.json`):** Separately tracks actual USDC realised by the canonical `iAERO` and `LIQ` staking converters (swap outputs plus direct USDC receipts, excluding internal pushes/notifications) alongside unsold converter inventory valued via registered Aero pools.

## Local Development

Requires **Node.js >= 22.19.0** (see `.nvmrc`).

```bash
npm ci
npm run dev
```

The local preview runs at `http://127.0.0.1:4317` (`?demo=1` loads a sample read-only account). Browser bundles contain no private RPC keys or quote credentials; public WalletConnect configuration lives in `config/wallet.public.json`.

## Production Build & Deployment

```bash
npm run pages:build   # outputs .vercel/output/static for Cloudflare Pages auto-deploy
npm run build:pages   # outputs isolated .release/pages + manifest for manual preview/checks
```

Both commands compile the React/Vite bundle and the Pages Worker (`worker/pages.ts`), strip public source maps, generate `_routes.json` and security `_headers` (CSP, HSTS, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`), and verify no local filesystem paths leak into build outputs (`scripts/check-release-paths.mjs`).

### Required Cloudflare Pages Bindings

- `BASE_READ_RPC_URLS` (secret): JSON array of server-side Base RPC HTTPS endpoint(s)
- `ZERO_EX_API_KEY` (secret): server-side 0x quote API credential
- `YIELD_DB` (D1 binding): shared Cloudflare D1 protocol-history ledger
- `APP_ALLOWED_ORIGINS`: JSON array of allowed public HTTPS origins for app APIs
- `LEGACY_API_ORIGIN`: retained immutable deployment for legacy public API endpoints
- `COLLECTOR_ENABLED`: `"true"` when the scheduled history Worker (`config/wrangler.history.production.jsonc`) is active

### Scheduled Protocol History Worker

Configured in `config/wrangler.history.production.jsonc` (`worker/index.ts`, migrations in `worker/migrations/`). Requires Workers Paid, the encrypted `YIELD_RPC_SOURCES` binding, and the shared `YIELD_DB` D1 database. See `SHARED_HISTORY.md` for ledger invariants and observation-window rules.

## Verification

```bash
npm run typecheck
npm test
npm run test:rift
```

The reviewed protocol clients in `src/protocol/` retain their byte-pinned identities recorded in `REVIEWED_CLIENT_SOURCE.json`, and restored Rift modules are tracked in `RESTORED_RIFT_SOURCE.json`.
