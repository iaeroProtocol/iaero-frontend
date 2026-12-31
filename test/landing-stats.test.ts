import {describe,it,expect} from 'vitest';
import {
  DEFAULT_CHAINS,
  formatCompactMillions,
  formatCompactUsd,
  formatPct,
  formatUtcObserved,
  parseLandingStats,
  parseWad,
} from '../src/landing/stats';

describe('landing page live protocol stats',()=>{
  it('parses WAD strings safely without precision crashes or throwing on invalid inputs',()=>{
    expect(parseWad('4869856428120839818135191')).toBeCloseTo(4869856.428,2);
    expect(parseWad('0')).toBe(0);
    expect(parseWad('-1')).toBeNull();
    expect(parseWad('abc')).toBeNull();
    expect(parseWad(null)).toBeNull();
  });

  it('extracts live APY, sAERO backing, TVL, peg, and active chains from real API payloads',()=>{
    const stats=parseLandingStats(
      {
        asOfTimestamp:1798712100,
        summary:{
          annualised:{
            stakersNetApy:17.510976953778883,
            stakersNetApr:16.16114970429061,
            grossApy:19.33635149478419,
            earnedIncomeUsdcWad:'7339513197383733339394',
            capitalUsdcWad:'2161239397258889686922911',
          },
        },
        chains:[
          {chainId:8453,name:'Base'},
          {chainId:1,name:'Ethereum'},
          {chainId:10,name:'OP Mainnet'},
          {chainId:42161,name:'Arbitrum One'},
          {chainId:4663,name:'Robinhood Chain'},
          {chainId:57073,name:'Ink'},
          {chainId:99901,name:'Elysium'},
        ],
      },
      {
        metrics:{
          market:{
            tvlUsdcWad:'2183358899457888177896826',
            iaeroPegWad:'875995247825889133',
            iaeroPriceUsdcWad:'392745052847790868',
            blockTimestamp:1798714543,
          },
          protocolBacking:{
            totalAero:'4869856428120839818135191',
          },
        },
      },
    );
    expect(stats.loaded).toBe(true);
    expect(formatPct(stats.stakersNetApy)).toBe('17.5%');
    expect(formatPct(stats.stakersNetApr)).toBe('16.2%');
    expect(formatCompactMillions(stats.backingAero)).toBe('4.87M');
    expect(formatCompactUsd(stats.tvlUsdc)).toBe('$2.18M');
    expect(formatCompactUsd(stats.earned7dUsdc)).toBe('$7.3k');
    expect(formatPct(stats.iaeroPegPct)).toBe('87.6%');
    expect(stats.activeChains).toHaveLength(7);
    expect(formatUtcObserved(stats.asOfTimestamp)).toContain('UTC');
  });

  it('degrades gracefully to dashes and default chain list when APIs are unavailable',()=>{
    const stats=parseLandingStats(null,null);
    expect(stats.loaded).toBe(false);
    expect(stats.activeChains).toEqual(DEFAULT_CHAINS);
    expect(formatPct(stats.stakersNetApy)).toBe('—');
    expect(formatCompactUsd(stats.tvlUsdc)).toBe('—');
    expect(formatCompactMillions(stats.backingAero)).toBe('—');
    expect(formatUtcObserved(stats.asOfTimestamp)).toBeNull();
  });
});
