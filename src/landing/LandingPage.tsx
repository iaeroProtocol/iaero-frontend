import {useEffect,useState} from 'react';
import {BrandMark,Icon,TokenIcon} from '../icons';
import {
  EMPTY_STATS,
  fetchLandingStats,
  formatCompactMillions,
  formatCompactUsd,
  formatPct,
  formatUtcObserved,
  type LandingStats,
} from './stats';

const APP_ORIGIN = 'https://app.iaero.finance';
const DOCS_URL = 'https://docs.iaero.finance';
const SWEEPER_URL = 'https://sweeper.iaero.finance';
const GITHUB_URL = 'https://github.com/iaeroProtocol';
const TWITTER_URL = 'https://x.com/iaeroProtocol';
const DISCORD_URL = 'https://discord.gg/YypP6DG3';

type Theme = 'light' | 'dark';

function readTheme(): Theme {
  if (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark') return 'dark';
  return 'light';
}

function applyTheme(next: Theme) {
  document.documentElement.dataset.theme = next;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', next === 'dark' ? '#0a111e' : '#f6f7f9');
  try {
    localStorage.setItem('iaero.preview.theme', next);
  } catch {
    // Ignore private-mode storage restrictions.
  }
}

function LandingOrbitalScene() {
  return (
    <div className="lp-orbital" aria-hidden="true">
      <svg viewBox="0 0 640 470" fill="none">
        <defs>
          <radialGradient id="lp-aura">
            <stop stopColor="#266ffe" stopOpacity=".36" />
            <stop offset="1" stopColor="#266ffe" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="lp-planet" cx=".26" cy=".2" r=".86">
            <stop stopColor="#b4e6ff" />
            <stop offset=".19" stopColor="#5abaff" />
            <stop offset=".5" stopColor="#2175f3" />
            <stop offset=".79" stopColor="#0630ac" />
            <stop offset="1" stopColor="#030f45" />
          </radialGradient>
          <linearGradient id="lp-ring" x1="136" y1="360" x2="514" y2="100" gradientUnits="userSpaceOnUse">
            <stop stopColor="#4a6c9f" />
            <stop offset=".25" stopColor="#e6f4ff" />
            <stop offset=".43" stopColor="#658bb9" />
            <stop offset=".72" stopColor="#f1f8ff" />
            <stop offset="1" stopColor="#203c6d" />
          </linearGradient>
          <linearGradient id="lp-line" x1="204" y1="130" x2="449" y2="354" gradientUnits="userSpaceOnUse">
            <stop stopColor="#e3f7ff" stopOpacity=".7" />
            <stop offset="1" stopColor="#75b9ff" stopOpacity=".07" />
          </linearGradient>
          <clipPath id="lp-ball">
            <circle cx="336" cy="236" r="135" />
          </clipPath>
        </defs>
        <ellipse cx="335" cy="250" rx="284" ry="222" fill="url(#lp-aura)" />
        <g className="lp-orbital-float">
          <ellipse cx="334" cy="247" rx="233" ry="68" transform="rotate(-33 334 247)" stroke="#6582ad" strokeOpacity=".28" strokeWidth="1" />
          <ellipse cx="334" cy="247" rx="206" ry="57" transform="rotate(-33 334 247)" stroke="url(#lp-ring)" strokeWidth="9" />
          <circle cx="336" cy="236" r="135" fill="url(#lp-planet)" />
          <g clipPath="url(#lp-ball)" stroke="url(#lp-line)" strokeWidth=".8" opacity=".6">
            {[-108, -72, -36, 0, 36, 72, 108].map((y) => (
              <ellipse key={y} cx="336" cy={236 + y * 0.86} rx={Math.sqrt(135 ** 2 - y ** 2)} ry="26" transform="rotate(-18 336 236)" />
            ))}
            {[30, 61, 93, 120].map((x) => (
              <ellipse key={x} cx="336" cy="236" rx={x} ry="135" transform="rotate(-18 336 236)" />
            ))}
            <path d="m231 148 205 190M227 325l202-185" strokeOpacity=".25" />
          </g>
          <circle cx="336" cy="236" r="134.5" stroke="#c9eaff" strokeOpacity=".26" />
          <path d="M161 355c18 31 112 0 211-64s164-140 146-170" stroke="url(#lp-ring)" strokeWidth="10" strokeLinecap="round" />
          <path d="M161 353c18 31 112 0 211-64s164-140 146-170" stroke="#e0f4ff" strokeOpacity=".7" strokeWidth="1" />
          <g transform="translate(336 229) rotate(-18)">
            <path d="m0-49 45 48L0 47-45-1 0-49Z" fill="#c2e8ff" fillOpacity=".16" stroke="#d5efff" strokeOpacity=".65" strokeWidth="1.4" />
            <path d="m0-27 25 26L0 25-25-26 0-27Z" stroke="#d6f0ff" strokeOpacity=".62" strokeWidth="1" />
          </g>
        </g>
        <circle cx="154" cy="116" r="3.5" fill="#91bffb" />
        <circle cx="512" cy="335" r="2" fill="#74b4ff" />
        <path d="M502 110h8m-4-4v8M178 303h6m-3-3v6" stroke="#8eb1e0" strokeOpacity=".6" />
        <circle cx="191" cy="372" r="1.4" fill="#c5daff" />
        <circle cx="483" cy="85" r="1.2" fill="#c5daff" />
        <g className="lp-orbital-chip">
          <rect x="444" y="298" width="118" height="44" rx="13" fill="#13223b" fillOpacity=".88" stroke="#6a8aaf" strokeOpacity=".38" />
          <circle cx="468" cy="320" r="10" fill="#326dea" />
          <path d="m468 314 5.5 6-5.5 6-5.5-6 5.5-6Z" stroke="#fff" strokeWidth="1.5" />
          <text x="486" y="325" fill="#e8f0fe" fontFamily="Manrope,sans-serif" fontSize="13" fontWeight="700">
            iAERO
          </text>
        </g>
      </svg>
    </div>
  );
}

export function LandingPage() {
  const [theme, setTheme] = useState<Theme>(readTheme);
  const [stats, setStats] = useState<LandingStats>(EMPTY_STATS);

  useEffect(() => {
    if (window.location.search === '?from=app') {
      window.history.replaceState(null, '', window.location.pathname + window.location.hash);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 10000);
    fetchLandingStats(controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) setStats(next);
      })
      .finally(() => window.clearTimeout(timer));
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, []);

  const toggleTheme = () => {
    const next: Theme = theme === 'light' ? 'dark' : 'light';
    applyTheme(next);
    setTheme(next);
  };

  const observedLabel = formatUtcObserved(stats.asOfTimestamp);
  const chainCount = stats.activeChains.length;

  return (
    <div className="lp-shell">
      <a className="lp-skip-link" href="#main-content">
        Skip to content
      </a>

      <header className="lp-header">
        <div className="lp-container lp-header-inner">
          <a className="lp-brand" href="#top" aria-label="iAERO home">
            <BrandMark />
            <span>
              iAERO<span className="lp-wordmark-dot">.</span>
            </span>
          </a>

          <nav className="lp-nav" aria-label="Page sections">
            <a href="#what-is-iaero">What is iAERO</a>
            <a href="#why-iaero">Why iAERO</a>
            <a href="#how-it-works">How it works</a>
            <a href="#earn-your-way">Earn</a>
          </nav>

          <div className="lp-header-actions">
            <a className="lp-docs-link" href={DOCS_URL} target="_blank" rel="noreferrer">
              Docs <Icon name="up-right" size={13} />
            </a>
            <button
              type="button"
              className="lp-icon-btn"
              onClick={toggleTheme}
              aria-label={theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'}
            >
              <Icon name={theme === 'light' ? 'moon' : 'sun'} size={18} />
            </button>
            <a className="lp-btn lp-btn-primary lp-btn-sm" href={`${APP_ORIGIN}/#earn`}>
              <span>Launch App</span>
              <Icon name="arrow" size={15} />
            </a>
          </div>
        </div>
      </header>

      <main id="main-content" className="lp-main">
        {/* HERO */}
        <section id="top" className="lp-container lp-hero-wrap" aria-label="Introduction">
          <div className="lp-hero">
            <div className="lp-hero-grid" aria-hidden="true" />
            <div className="lp-hero-copy">
              <div className="lp-hero-eyebrow">
                <span className="lp-hero-eyebrow-line" />
                <span>LIQUID sAERO · BUILT ON BASE</span>
              </div>
              <h1>
                Stay liquid.
                <br />
                <span>Earn Aero’s real yield in USDC.</span>
              </h1>
              <p className="lp-hero-lead">
                iAERO turns max-locked, perpetually staked <strong>sAERO</strong> into one liquid token on Base — while
                autonomous keepers optimise voting across {chainCount} Aero chains and stream your rewards in clean USDC.
              </p>
              <div className="lp-hero-ctas">
                <a className="lp-btn lp-btn-hero" href={`${APP_ORIGIN}/#earn`}>
                  <span>Launch App</span>
                  <Icon name="arrow" size={16} />
                </a>
                <a className="lp-btn lp-btn-hero-ghost" href={`${APP_ORIGIN}/#get`}>
                  <span>Get iAERO</span>
                  <Icon name="up-right" size={15} />
                </a>
              </div>
              <div className="lp-hero-meta">
                <span className="lp-base-dot" aria-hidden="true" />
                <span>Live on Base · No lockup to hold or exit iAERO</span>
              </div>
            </div>
            <LandingOrbitalScene />
            <span className="lp-hero-signature" aria-hidden="true">
              AERO-POWERED. BASE-BUILT.
            </span>
          </div>

          {/* LIVE PROTOCOL METRICS STRIP */}
          <div className="lp-stats-card" role="region" aria-label="Live protocol figures">
            <div className="lp-stats-grid">
              <div className="lp-stat">
                <span className="lp-stat-label">Stakers Net APY</span>
                <strong className="lp-stat-value lp-stat-positive">
                  {formatPct(stats.stakersNetApy)}
                </strong>
                <p className="lp-stat-sub">
                  {stats.stakersNetApr !== null
                    ? `${formatPct(stats.stakersNetApr)} simple APR · 80% staker share`
                    : '7-day observed · 80% staker share'}
                </p>
              </div>

              <div className="lp-stat">
                <span className="lp-stat-label">Perpetual sAERO Backing</span>
                <strong className="lp-stat-value">
                  {stats.backingAero !== null ? `${formatCompactMillions(stats.backingAero)} AERO` : '—'}
                </strong>
                <p className="lp-stat-sub">Perpetual sAERO · #1584 + vault</p>
              </div>

              <div className="lp-stat">
                <span className="lp-stat-label">Aero Networks Covered</span>
                <strong className="lp-stat-value">{chainCount} Chains</strong>
                <p className="lp-stat-sub">
                  {stats.earned7dUsdc !== null
                    ? `${formatCompactUsd(stats.earned7dUsdc)} earned last 7 days`
                    : 'Harvested & bridged to Base daily'}
                </p>
              </div>

              <div className="lp-stat">
                <span className="lp-stat-label">iAERO Market Value</span>
                <strong className="lp-stat-value">{formatCompactUsd(stats.tvlUsdc)}</strong>
                <p className="lp-stat-sub">
                  {stats.iaeroPegPct !== null
                    ? `Peg ${formatPct(stats.iaeroPegPct)} AERO · live on-chain`
                    : 'Liquid secondary markets on Base'}
                </p>
              </div>
            </div>

            <div className="lp-stats-footer">
              <span className="lp-live-pill">
                <span className={`lp-live-dot${stats.loaded ? ' is-live' : ''}`} aria-hidden="true" />
                {observedLabel ? `Live on-chain data · observed ${observedLabel}` : 'Live on-chain protocol telemetry'}
              </span>
              <a className="lp-text-link" href={`${APP_ORIGIN}/#overview`}>
                Inspect full protocol data <Icon name="arrow" size={14} />
              </a>
            </div>
          </div>
        </section>

        {/* SECTION 1: WHAT IS iAERO */}
        <section id="what-is-iaero" className="lp-container lp-section">
          <div className="lp-section-head">
            <p className="lp-eyebrow">WHAT IS iAERO?</p>
            <h2>All the yield of max-locked sAERO — none of the 4-year lockup.</h2>
            <p className="lp-section-lead">
              Aero channels 100% of exchange fees and incentives to <strong>sAERO</strong> stakers, but earning full
              weight means locking AERO for years and managing cross-chain votes and claims every 47 hours. iAERO gives
              you that earning power in one liquid, transferable token.
            </p>
          </div>

          <div className="lp-compare-grid">
            <article className="lp-card lp-compare-card lp-compare-diy">
              <div className="lp-compare-top">
                <span className="lp-pill lp-pill-neutral">Managing sAERO yourself</span>
                <h3>Heavy lockups &amp; constant upkeep</h3>
              </div>
              <ul className="lp-check-list lp-list-muted">
                <li>
                  <span className="lp-bullet lp-bullet-muted" aria-hidden="true">
                    <Icon name="minus" size={14} />
                  </span>
                  <span>Lock AERO for up to 4 years (or perpetually) to keep maximum weight.</span>
                </li>
                <li>
                  <span className="lp-bullet lp-bullet-muted" aria-hidden="true">
                    <Icon name="minus" size={14} />
                  </span>
                  <span>Track pool fees, dilution, and re-allocate votes every 47 hours across {chainCount} chains.</span>
                </li>
                <li>
                  <span className="lp-bullet lp-bullet-muted" aria-hidden="true">
                    <Icon name="minus" size={14} />
                  </span>
                  <span>Claim, bridge, and swap dozens of small reward tokens across L1 and L2s.</span>
                </li>
                <li>
                  <span className="lp-bullet lp-bullet-muted" aria-hidden="true">
                    <Icon name="minus" size={14} />
                  </span>
                  <span>Maintain native gas tokens across Base, Ethereum, OP, Arbitrum, Ink, Robinhood &amp; Elysium.</span>
                </li>
              </ul>
            </article>

            <article className="lp-card lp-compare-card lp-compare-iaero">
              <div className="lp-compare-top">
                <span className="lp-pill lp-pill-blue">With iAERO</span>
                <h3>Liquid, autonomous &amp; paid in USDC</h3>
              </div>
              <ul className="lp-check-list">
                <li>
                  <span className="lp-bullet lp-bullet-green" aria-hidden="true">
                    <Icon name="check" size={14} />
                  </span>
                  <span>
                    <strong>Stay liquid:</strong> hold a standard ERC-20 on Base and exit via open markets anytime.
                  </span>
                </li>
                <li>
                  <span className="lp-bullet lp-bullet-green" aria-hidden="true">
                    <Icon name="check" size={14} />
                  </span>
                  <span>
                    <strong>Automated {chainCount}-chain voting:</strong> risk-adjusted keepers rebalance across Aero every cooldown.
                  </span>
                </li>
                <li>
                  <span className="lp-bullet lp-bullet-green" aria-hidden="true">
                    <Icon name="check" size={14} />
                  </span>
                  <span>
                    <strong>Clean USDC income:</strong> every fee and incentive is harvested, bridged, and converted to USDC daily.
                  </span>
                </li>
                <li>
                  <span className="lp-bullet lp-bullet-green" aria-hidden="true">
                    <Icon name="check" size={14} />
                  </span>
                  <span>
                    <strong>Your choice of payout:</strong> stream claimable USDC with <strong>xiAERO</strong> or auto-compound with <strong>aXiAERO</strong>.
                  </span>
                </li>
              </ul>
            </article>
          </div>
        </section>

        {/* SECTION 2: WHAT'S GREAT ABOUT iAERO */}
        <section id="why-iaero" className="lp-container lp-section">
          <div className="lp-section-head">
            <p className="lp-eyebrow">WHY iAERO</p>
            <h2>Built for effortless, verifiable real yield.</h2>
            <p className="lp-section-lead">
              Every piece of iAERO is engineered to maximise real protocol income while keeping the experience calm,
              transparent, and simple to use.
            </p>
          </div>

          <div className="lp-feature-grid">
            <article className="lp-card lp-feature-card">
              <div className="lp-feature-icon">
                <TokenIcon token="iAERO" size={42} />
              </div>
              <h3>Liquid by design</h3>
              <p>
                Backed by permanently staked <strong>sAERO</strong> earning maximum allocation weight on Aero — yet your
                iAERO stays liquid and transferable on Base whenever your plans change.
              </p>
            </article>

            <article className="lp-card lp-feature-card">
              <div className="lp-feature-icon">
                <TokenIcon token="USDC" size={42} />
              </div>
              <h3>Real USDC, zero reward dust</h3>
              <p>
                Forget claiming 40 obscure reward tokens across {chainCount} networks. Keepers harvest every chain daily,
                bridge proceeds back to Base, convert to <strong>USDC</strong>, and stream 80% directly to stakers.
              </p>
            </article>

            <article className="lp-card lp-feature-card">
              <div className="lp-feature-icon lp-icon-badge lp-icon-badge-blue">
                <Icon name="globe" size={22} />
              </div>
              <h3>Autonomous {chainCount}-chain yield engine</h3>
              <p>
                Our planner models trading fees, competitor dilution, and downside protection before every re-vote —
                routing voting power across every active Aero network, including Base tokenized stocks and emerging chains.
              </p>
            </article>

            <article className="lp-card lp-feature-card">
              <div className="lp-feature-icon lp-icon-badge lp-icon-badge-green">
                <Icon name="shield" size={22} />
              </div>
              <h3>Radical on-chain transparency</h3>
              <p>
                Open-source contracts, live multi-chain yield history, downloadable claim receipts, and verifiable
                on-chain swaps. Pending estimates and realised USDC receipts are always shown separately.
              </p>
            </article>
          </div>

          <div className="lp-chains-bar" aria-label="Supported Aero networks">
            <span className="lp-chains-title">Actively harvested across Aero</span>
            <div className="lp-chains-list">
              {stats.activeChains.map((name) => (
                <span key={name} className="lp-chain-chip">
                  <span className="lp-chain-dot" aria-hidden="true" />
                  {name}
                </span>
              ))}
            </div>
          </div>
        </section>

        {/* SECTION 3: HOW IT WORKS */}
        <section id="how-it-works" className="lp-container lp-section">
          <div className="lp-section-head">
            <p className="lp-eyebrow">HOW IT WORKS</p>
            <h2>Three simple steps from wallet to real yield.</h2>
          </div>

          <ol className="lp-steps-grid">
            <li className="lp-card lp-step-card">
              <div className="lp-step-head">
                <span className="lp-step-num">01</span>
                <TokenIcon token="iAERO" size={38} />
              </div>
              <h3>Get liquid iAERO</h3>
              <p>
                Swap into iAERO on Base or route directly from other chains inside the app’s <strong>Get iAERO</strong>{' '}
                flow. No lockups, no waiting periods.
              </p>
              <a className="lp-text-link" href={`${APP_ORIGIN}/#get`}>
                Get iAERO <Icon name="arrow" size={14} />
              </a>
            </li>

            <li className="lp-card lp-step-card">
              <div className="lp-step-head">
                <span className="lp-step-num">02</span>
                <TokenIcon token="stiAERO" size={38} />
              </div>
              <h3>Stake once, your way</h3>
              <p>
                Choose <strong>xiAERO</strong> to stream claimable USDC straight to you, or <strong>aXiAERO</strong> to
                hold a hands-free compounding share of the same pool.
              </p>
              <a className="lp-text-link" href={`${APP_ORIGIN}/#earn`}>
                Compare staking <Icon name="arrow" size={14} />
              </a>
            </li>

            <li className="lp-card lp-step-card">
              <div className="lp-step-head">
                <span className="lp-step-num">03</span>
                <TokenIcon token="USDC" size={38} />
              </div>
              <h3>Claim or exit anytime</h3>
              <p>
                USDC rewards stream continuously while funded. Claim USDC on your schedule, unstake principal anytime,
                or trade iAERO on Base whenever you like.
              </p>
              <a className="lp-text-link" href={`${APP_ORIGIN}/#overview`}>
                See live income <Icon name="arrow" size={14} />
              </a>
            </li>
          </ol>

          <div className="lp-disclosure" role="note">
            <Icon name="info" size={17} />
            <p>
              <strong>Clear mechanics:</strong> AERO deposited into the protocol vault enters a permanent-lock{' '}
              <strong>sAERO</strong> stake and cannot be redeemed directly for AERO. Liquidity for entering or exiting
              iAERO is provided by open secondary markets on Base.
            </p>
          </div>
        </section>

        {/* SECTION 4: EARN YOUR WAY (xiAERO vs aXiAERO + Ecosystem) */}
        <section id="earn-your-way" className="lp-container lp-section">
          <div className="lp-section-head">
            <p className="lp-eyebrow">EARN YOUR WAY</p>
            <h2>USDC cash flow, or hands-free compounding.</h2>
            <p className="lp-section-lead">
              Both routes draw from the exact same real USDC yield stream — pick the format that fits your portfolio.
            </p>
          </div>

          <div className="lp-earn-grid">
            <article className="lp-card lp-earn-card">
              <div className="lp-earn-top">
                <div className="lp-earn-title">
                  <TokenIcon token="USDC" size={40} />
                  <div>
                    <h3>xiAERO</h3>
                    <span>Flexible USDC yield</span>
                  </div>
                </div>
                <span className="lp-pill lp-pill-green">Paid in USDC</span>
              </div>
              <p>
                Stake iAERO 1:1 into xiAERO and earn a continuous stream of real USDC rewards. Ideal if you want steady
                stablecoin cash flow you can claim whenever you choose, with full control over your principal.
              </p>
              <ul className="lp-mini-list">
                <li>
                  <Icon name="check" size={15} /> Streamed directly in USDC on Base
                </li>
                <li>
                  <Icon name="check" size={15} /> Claim rewards separately from principal
                </li>
                <li>
                  <Icon name="check" size={15} /> Withdraw iAERO principal anytime
                </li>
              </ul>
              <a className="lp-btn lp-btn-secondary lp-full-width" href={`${APP_ORIGIN}/#earn`}>
                <span>Stake for xiAERO</span>
                <Icon name="arrow" size={15} />
              </a>
            </article>

            <article className="lp-card lp-earn-card lp-earn-featured">
              <div className="lp-earn-top">
                <div className="lp-earn-title">
                  <TokenIcon token="stiAERO" size={40} />
                  <div>
                    <h3>aXiAERO</h3>
                    <span>Compounding vault</span>
                  </div>
                </div>
                <span className="lp-pill lp-pill-blue">Auto-compounding</span>
              </div>
              <p>
                Deposit once into aXiAERO and let the vault do the work. Streamed USDC is automatically converted into
                more iAERO on Base, steadily increasing the iAERO backing each share over time.
              </p>
              <ul className="lp-mini-list">
                <li>
                  <Icon name="check" size={15} /> Zero manual claiming or swapping
                </li>
                <li>
                  <Icon name="check" size={15} /> Compounds your share of the same xiAERO stream
                </li>
                <li>
                  <Icon name="check" size={15} /> Redeem shares back to iAERO anytime
                </li>
              </ul>
              <a className="lp-btn lp-btn-primary lp-full-width" href={`${APP_ORIGIN}/#earn`}>
                <span>Explore aXiAERO</span>
                <Icon name="arrow" size={15} />
              </a>
            </article>
          </div>

          <div className="lp-ecosystem-grid" aria-label="More in the iAERO ecosystem">
            <a className="lp-card lp-eco-card" href={`${APP_ORIGIN}/#liq`}>
              <TokenIcon token="LIQ" size={38} />
              <div className="lp-eco-copy">
                <strong>LIQ Protocol Token</strong>
                <span>Stake LIQ to participate in iAERO protocol fee share paid in USDC.</span>
              </div>
              <span className="lp-eco-arrow">
                Manage LIQ <Icon name="up-right" size={14} />
              </span>
            </a>

            <a className="lp-card lp-eco-card" href={SWEEPER_URL} target="_blank" rel="noreferrer">
              <span className="lp-eco-spark">
                <Icon name="spark" size={20} />
              </span>
              <div className="lp-eco-copy">
                <strong>Multi-Chain Token Sweeper</strong>
                <span>Cleanly batch-swap dust and reward tokens into USDC or WETH across EVM &amp; Solana.</span>
              </div>
              <span className="lp-eco-arrow">
                Open Sweeper <Icon name="up-right" size={14} />
              </span>
            </a>
          </div>
        </section>

        {/* CLOSING CTA */}
        <section className="lp-container lp-cta-section" aria-label="Get started">
          <div className="lp-cta-banner">
            <div className="lp-cta-copy">
              <p className="lp-eyebrow lp-eyebrow-light">LIQUID BY DESIGN</p>
              <h2>Put Aero’s exchange revenue to work — without locking up for 4 years.</h2>
              <p>
                Open the app to inspect live {chainCount}-chain protocol yield, acquire iAERO, or start earning USDC on Base.
              </p>
            </div>
            <div className="lp-cta-actions">
              <a className="lp-btn lp-btn-hero" href={`${APP_ORIGIN}/#earn`}>
                <span>Launch App</span>
                <Icon name="arrow" size={16} />
              </a>
              <a className="lp-btn lp-btn-hero-ghost" href={DOCS_URL} target="_blank" rel="noreferrer">
                <span>Read Documentation</span>
                <Icon name="up-right" size={15} />
              </a>
            </div>
          </div>
        </section>
      </main>

      <footer className="lp-footer">
        <div className="lp-container lp-footer-inner">
          <div className="lp-footer-brand">
            <BrandMark className="lp-footer-mark" />
            <span>iAERO</span>
            <small>A more liquid future.</small>
          </div>
          <nav className="lp-footer-nav" aria-label="Resources">
            <a href={`${APP_ORIGIN}/#earn`}>Launch App</a>
            <a href={`${APP_ORIGIN}/#overview`}>Protocol Overview</a>
            <a href={DOCS_URL} target="_blank" rel="noreferrer">
              Docs <Icon name="up-right" size={12} />
            </a>
            <a href={SWEEPER_URL} target="_blank" rel="noreferrer">
              Sweeper <Icon name="up-right" size={12} />
            </a>
            <a href={GITHUB_URL} target="_blank" rel="noreferrer">
              GitHub <Icon name="up-right" size={12} />
            </a>
            <a href={TWITTER_URL} target="_blank" rel="noreferrer">
              X / Twitter <Icon name="up-right" size={12} />
            </a>
            <a href={DISCORD_URL} target="_blank" rel="noreferrer">
              Discord <Icon name="up-right" size={12} />
            </a>
          </nav>
          <span className="lp-footer-copy">© 2026 iAERO</span>
        </div>
        <div className="lp-container lp-footer-sub">
          Base network · Non-custodial smart contracts · Past observed yield does not guarantee future returns.
        </div>
      </footer>
    </div>
  );
}
