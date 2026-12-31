// Pure, zero-dependency live protocol metrics parser and loader for the iAERO landing page.
// Reads same-origin /api/protocol-yield/summary and /api/contracts?compact=1 on iaero.finance.

export interface LandingStats {
  stakersNetApy: number | null;
  stakersNetApr: number | null;
  grossApy: number | null;
  earned7dUsdc: number | null;
  backingAero: number | null;
  tvlUsdc: number | null;
  iaeroPegPct: number | null;
  iaeroPriceUsdc: number | null;
  activeChains: string[];
  asOfTimestamp: number | null;
  loaded: boolean;
}

export const DEFAULT_CHAINS = [
  'Base',
  'Ethereum',
  'OP Mainnet',
  'Arbitrum One',
  'Robinhood Chain',
  'Ink',
  'Elysium',
];

export const EMPTY_STATS: LandingStats = {
  stakersNetApy: null,
  stakersNetApr: null,
  grossApy: null,
  earned7dUsdc: null,
  backingAero: null,
  tvlUsdc: null,
  iaeroPegPct: null,
  iaeroPriceUsdc: null,
  activeChains: DEFAULT_CHAINS,
  asOfTimestamp: null,
  loaded: false,
};

export function parseWad(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^\d{1,78}$/.test(raw)) return null;
  try {
    const v = BigInt(raw);
    if (v < 0n) return null;
    const whole = v / 10n ** 18n;
    const frac = v % 10n ** 18n;
    const n = Number(whole) + Number(frac) / 1e18;
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

export function finiteNum(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

export function parseLandingStats(yieldSummary: unknown, contractsCompact: unknown): LandingStats {
  const ys = (yieldSummary && typeof yieldSummary === 'object' ? yieldSummary : null) as Record<string, any> | null;
  const cc = (contractsCompact && typeof contractsCompact === 'object' ? contractsCompact : null) as Record<string, any> | null;

  const ann = ys?.summary?.annualised ?? null;
  const market = cc?.metrics?.market ?? null;
  const backing = cc?.metrics?.protocolBacking ?? null;

  const stakersNetApy = finiteNum(ann?.stakersNetApy);
  const stakersNetApr = finiteNum(ann?.stakersNetApr);
  const grossApy = finiteNum(ann?.grossApy ?? ann?.earnedApy);
  const earned7dUsdc = parseWad(ann?.earnedIncomeUsdcWad);

  const backingAero = parseWad(backing?.totalAero ?? cc?.metrics?.backingAero);
  const tvlUsdc = parseWad(market?.tvlUsdcWad) ?? parseWad(ann?.capitalUsdcWad);
  const pegWad = parseWad(market?.iaeroPegWad);
  const iaeroPegPct = pegWad !== null && pegWad > 0 ? pegWad * 100 : null;
  const iaeroPriceUsdc = parseWad(market?.iaeroPriceUsdcWad) ?? parseWad(ann?.iaeroPriceUsdcWad);

  const chainNames = Array.isArray(ys?.chains)
    ? ys.chains
        .map((c: any) => (typeof c?.name === 'string' ? c.name.trim() : ''))
        .filter(Boolean)
    : [];

  const asOfTimestamp =
    finiteNum(ys?.asOfTimestamp) ??
    finiteNum(market?.blockTimestamp) ??
    null;

  return {
    stakersNetApy,
    stakersNetApr,
    grossApy,
    earned7dUsdc,
    backingAero,
    tvlUsdc,
    iaeroPegPct,
    iaeroPriceUsdc,
    activeChains: chainNames.length > 0 ? chainNames : DEFAULT_CHAINS,
    asOfTimestamp,
    loaded: Boolean(ys || cc),
  };
}

export function formatPct(v: number | null, digits = 1): string {
  if (v === null) return '—';
  return `${v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`;
}

export function formatCompactMillions(v: number | null, suffix = ''): string {
  if (v === null) return '—';
  if (v >= 1_000_000) {
    return `${(v / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}M${suffix}`;
  }
  if (v >= 1_000) {
    return `${(v / 1_000).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}k${suffix}`;
  }
  return `${v.toLocaleString('en-US', { maximumFractionDigits: 0 })}${suffix}`;
}

export function formatCompactUsd(v: number | null): string {
  if (v === null) return '—';
  if (v >= 1_000_000) {
    return `$${(v / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}M`;
  }
  if (v >= 1_000) {
    return `$${(v / 1_000).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}k`;
  }
  return `$${v.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}

export function formatUtcObserved(tsSeconds: number | null): string | null {
  if (tsSeconds === null) return null;
  const d = new Date(tsSeconds * 1000);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  }) + ' UTC';
}

export async function fetchLandingStats(signal?: AbortSignal): Promise<LandingStats> {
  const safeJson = async (url: string) => {
    try {
      const res = await fetch(url, { cache: 'no-store', signal });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  };
  const [ys, cc] = await Promise.all([
    safeJson('/api/protocol-yield/summary'),
    safeJson('/api/contracts?compact=1'),
  ]);
  return parseLandingStats(ys, cc);
}
