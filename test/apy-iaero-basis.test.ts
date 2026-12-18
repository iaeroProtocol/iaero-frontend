// 16 Nov 2026 earned-APY audit (sAERO/MigrationDocs/evidence/2026-11-16/earned-apy-audit):
// the 9-16 Nov window, rebuilt from the recorder's own saved observations and
// claims, with the window-end iAERO market read at Base block 58284371.
import {describe,it,expect} from 'vitest';
import audit from './fixtures/apy-audit-2026-11-16.json';
import policy from '../config/protocol-yield.json';
import registry from '../config/base.registry.json';
import {annualisedApy,blankLedger,simpleApr,summariseYield,validateLedger,CAPITAL_BASIS,PRE_IAERO_BASIS_REASON,IAERO_MARKET_UNAVAILABLE_REASON,XIAERO_STAKE_UNAVAILABLE_REASON,WEEK,type YieldIaeroMarket,type YieldLedger} from '../src/protocol-data/yield-model';
import {clSpotPrice,iaeroUsdcPrice,reservePrice} from '../server/protocol-metrics';
import {validateYieldReport} from '../src/protocol-data/validate-report';
import {protocolYieldDisplay} from '../src/protocol-data/yield-display';
import {observedIaeroYield,selectIaeroYieldEstimate} from '../src/live/iaero-yield';
import {historicalYieldView} from '../src/live/yield-history-explorer';
import {loadLiqYield,readProtocolIncome} from '../server/liq-yield';
import {expectedYieldPosition} from '../src/protocol-data/identity';

const E=10n**18n,r=audit.endBlockReads,now=audit.end.timestamp,chainIds=audit.chains.map(c=>c.chainId),startedAt=Date.parse(audit.positionCreatedAt)/1000;
// Window-end market from the raw END-block reads, with the Pages formulas.
const aero=reservePrice(BigInt(r.aeroUsdcPool.reserves[0]),BigInt(r.aeroUsdcPool.reserves[1]),18,6)!,peg=clSpotPrice(BigInt(r.aeroIaeroClPool.sqrtPriceX96),r.aeroIaeroClPool.token0.toLowerCase()===registry.legacy.iAERO.toLowerCase(),18,18)!;
const endMarket=():YieldIaeroMarket=>({block:r.block,observedAt:r.timestamp,aeroPriceUsdcWad:aero.toString(),iaeroPegWad:peg.toString(),iaeroPriceUsdcWad:(aero*peg/E).toString(),iaeroTotalSupply:r.iaeroTotalSupply,iaeroDecimals:18,xiaeroTotalStaked:r.xiaeroTotalSupply,xiaeroCore:'0x44d8172b95a208082327f58c5b42269d48a34847',stakersBps:8000,errors:[]});
function ledger(market:YieldIaeroMarket|null=endMarket()):YieldLedger{
 const s=blankLedger(expectedYieldPosition);
 for(const c of audit.chains)s.cursors[c.chainId]={block:c.indexedThrough!,hash:'0x'+'11'.repeat(32),timestamp:c.timestamp!,fromBlock:'0',providers:1,complete:true,gauges:[]};
 s.snapshots.push(structuredClone(audit.base) as any,{...structuredClone(audit.end),...(market?{iaeroMarket:market}:{})} as any);
 s.claims=structuredClone(audit.claims) as any;validateLedger(s,expectedYieldPosition);return s;
}
const summary=(s:YieldLedger)=>summariseYield(s,now,chainIds,policy.economicAssetAliases,{startedAt});
// The shape the recorder saves and /api/protocol-yield serves.
const report=(s=ledger())=>({status:'OBSERVED',positionId:'1584',createdAt:audit.positionCreatedAt,asOfTimestamp:now,readAtMs:audit.readAtMs,summary:summary(s),chains:audit.chains,assets:audit.end.assets,claims:[],errors:[],storedClaims:s.claims.length,storedObservations:s.snapshots.length}) as any;

describe('9-16 Nov 2026 window on the iAERO window-end basis',()=>{
 it('reads the window-end iAERO price the audit used: AERO $0.430164 × 0.839623',()=>{
  expect(Number(aero)/1e18).toBeCloseTo(0.430164,6);expect(Number(peg)/1e18).toBeCloseTo(0.839623,6);expect(Number(endMarket().iaeroPriceUsdcWad)/1e18).toBeCloseTo(0.361175,6);
 });
 it('keeps the income exactly as reported and reproduces the gross 31.49% / 27.45% on iAERO market value',()=>{
  const a=summary(ledger()).annualised;
  expect(a.earnedIncomeUsdcWad).toBe(audit.reportedEarnedIncomeUsdcWad);expect(a.windowSeconds).toBe(WEEK);expect(a.windowStart).toBe(audit.base.timestamp);
  expect(a.capitalBasis).toBe(CAPITAL_BASIS);expect(Number(BigInt(a.capitalUsdcWad!)/E)).toBe(2031033);
  expect(a.grossApy!.toFixed(2)).toBe('31.49');expect(a.grossApr!.toFixed(2)).toBe('27.45');expect(a.earnedApy).toBe(a.grossApy);
  expect(a).toMatchObject({iaeroPriceObservedAt:r.timestamp,iaeroPriceBlock:r.block,iaeroTotalSupply:r.iaeroTotalSupply,xiaeroTotalStaked:r.xiaeroTotalSupply,stakersBps:8000});
 });
 it('reports the xiAERO stakers’ net rate on staked iAERO at the same window-end price',()=>{
  const a=summary(ledger()).annualised,income=BigInt(a.earnedIncomeUsdcWad!),staked=BigInt(r.xiaeroTotalSupply)*BigInt(endMarket().iaeroPriceUsdcWad!)/E;
  expect(a.stakersNetIncomeUsdcWad).toBe((income*8000n/10000n).toString());expect(a.stakersCapitalUsdcWad).toBe(staked.toString());
  // All-END inputs (4,869,174 xiAERO at $0.361175): 28.79% compounded, 25.36% simple.
  expect(a.stakersNetApy!.toFixed(2)).toBe('28.79');expect(a.stakersNetApr!.toFixed(2)).toBe('25.36');expect(a.stakersNetUnavailableReason).toBeNull();
  // The lead's 28.64% / 25.25% is the same formula with the later 4,869,179 stake at ~$0.36279.
  const lead=4869179n*36279n*E/100000n,net=income*8000n/10000n;expect(annualisedApy(net,lead,WEEK)!.toFixed(2)).toBe('28.65');expect(simpleApr(net,lead,WEEK)!.toFixed(2)).toBe('25.25');
 });
 it('no longer uses the 22.09% basis (#1584 × AERO at the window start)',()=>{
  const a=summary(ledger()).annualised,old=annualisedApy(BigInt(audit.reportedEarnedIncomeUsdcWad),BigInt(audit.reportedCapitalUsdcWad),WEEK)!;
  expect(old.toFixed(2)).toBe('22.09');expect(audit.reportedEarnedApy).toBeCloseTo(old,9);
  expect(a.earnedApy).not.toBeCloseTo(old,0);expect(a.capitalUsdcWad).not.toBe(audit.reportedCapitalUsdcWad);
 });
 it('values capital only at the window END: the START observation does not move any rate',()=>{
  const before=summary(ledger()).annualised,s=ledger();s.snapshots[0].tvlUsdcWad=(BigInt(s.snapshots[0].tvlUsdcWad!)*10n).toString();
  const after=summary(s).annualised;for(const k of ['earnedApy','grossApr','stakersNetApy','stakersNetApr','capitalUsdcWad'] as const)expect(after[k]).toBe(before[k]);
  // Doubling the END iAERO price halves every simple rate.
  const m=endMarket();m.iaeroPegWad=(2n*BigInt(m.iaeroPegWad!)).toString();m.iaeroPriceUsdcWad=iaeroUsdcPrice(BigInt(m.aeroPriceUsdcWad!),BigInt(m.iaeroPegWad))!.toString();
  const doubled=summary(ledger(m)).annualised;expect(doubled.grossApr!).toBeCloseTo(before.grossApr!/2,6);expect(doubled.stakersNetApr!).toBeCloseTo(before.stakersNetApr!/2,6);expect(doubled.earnedIncomeUsdcWad).toBe(before.earnedIncomeUsdcWad);
 });
 it('states every input, so the public report validates and rejects any changed figure',()=>{
  expect(()=>validateYieldReport(report())).not.toThrow();
  const tamper:[string,(a:any)=>void][]=[['net rate',a=>a.stakersNetApy+=.01],['net simple rate',a=>a.stakersNetApr+=.01],['gross alias',a=>a.grossApy+=.01],['gross simple rate',a=>a.grossApr*=2],['capital',a=>a.capitalUsdcWad=(BigInt(a.capitalUsdcWad)+1n).toString()],['staked',a=>a.xiaeroTotalStaked=(BigInt(a.xiaeroTotalStaked)+E).toString()],['bps',a=>a.stakersBps=10000],['price time',a=>a.iaeroPriceObservedAt=a.windowEnd+1],['basis',a=>a.capitalBasis='aero-backing-at-window-start'],['net without reason',a=>{a.stakersNetApy=null;a.stakersNetApr=null;a.stakersNetIncomeUsdcWad=null;a.stakersCapitalUsdcWad=null;}]];
  for(const [,change] of tamper){const d=report();change(d.summary.annualised);expect(()=>validateYieldReport(d)).toThrow('Yield report unavailable');}
 });
});

describe('observations saved before the iAERO price was stored',()=>{
 it('still load, keep their income, and show no APY rather than the old AERO basis',()=>{
  const s=ledger(null);expect(()=>validateLedger(s,expectedYieldPosition)).not.toThrow();
  const a=summary(s).annualised;
  expect(a.earnedIncomeUsdcWad).toBe(audit.reportedEarnedIncomeUsdcWad);
  expect(a).toMatchObject({capitalBasis:null,capitalUsdcWad:null,earnedApy:null,grossApy:null,grossApr:null,receivedApy:null,stakersNetApy:null,earnedUnavailableReason:PRE_IAERO_BASIS_REASON,stakersNetUnavailableReason:PRE_IAERO_BASIS_REASON,iaeroPriceUsdcWad:null});
  const d=report(s);expect(()=>validateYieldReport(d)).not.toThrow();
  expect(protocolYieldDisplay(d)).toMatchObject({earned:null,net:null,netReason:PRE_IAERO_BASIS_REASON});
  expect(observedIaeroYield(d,undefined,audit.readAtMs)).toMatchObject({apy:null,reason:PRE_IAERO_BASIS_REASON});
 });
 it('names a failed window-end price or stake read instead of substituting another basis',()=>{
  const noPrice=endMarket();Object.assign(noPrice,{iaeroPegWad:null,iaeroPriceUsdcWad:null,errors:['iAERO/AERO CL pool could not be verified at this finalized block.']});
  expect(summary(ledger(noPrice)).annualised).toMatchObject({earnedApy:null,stakersNetApy:null,earnedUnavailableReason:IAERO_MARKET_UNAVAILABLE_REASON,earnedIncomeUsdcWad:audit.reportedEarnedIncomeUsdcWad});
  const noStake=endMarket();Object.assign(noStake,{xiaeroTotalStaked:null,xiaeroCore:null,errors:['The current xiAERO staking proof is unavailable. No legacy staking total is used.']});
  const a=summary(ledger(noStake)).annualised;expect(a.grossApy!.toFixed(2)).toBe('31.49');expect(a).toMatchObject({stakersNetApy:null,stakersNetUnavailableReason:XIAERO_STAKE_UNAVAILABLE_REASON});
  expect(()=>validateYieldReport(report(ledger(noStake)))).not.toThrow();
 });
 it('rejects a stored market whose facts do not agree',()=>{
  for(const change of [(m:any)=>m.iaeroPriceUsdcWad=(BigInt(m.iaeroPriceUsdcWad)+1n).toString(),(m:any)=>m.observedAt=audit.end.timestamp+1,(m:any)=>m.observedAt=audit.end.timestamp-3601,(m:any)=>m.xiaeroCore=null,(m:any)=>m.stakersBps=10001,(m:any)=>m.iaeroDecimals=37,(m:any)=>m.block='-1']){
   const m=endMarket();change(m);expect(()=>ledger(m)).toThrow('yield_snapshot_market_invalid');
  }
 });
});

describe('one figure everywhere',()=>{
 it('gives the API, Overview, the Stake page and the history explorer the same rates',()=>{
  const d=report(),a=d.summary.annualised,api=protocolYieldDisplay(d);
  const overview=observedIaeroYield(d,undefined,audit.readAtMs),stake=selectIaeroYieldEstimate(d,undefined,audit.readAtMs).rate;
  expect(overview.apy).toBe(a.stakersNetApy);expect(stake.apy).toBe(a.stakersNetApy);expect(api.net).toBe(a.stakersNetApy);expect(api.earned).toBe(a.grossApy);
  expect(overview).toMatchObject({apr:a.stakersNetApr,priceUsdcWad:a.iaeroPriceUsdcWad,priceObservedAt:r.timestamp,totalStaked:r.xiaeroTotalSupply,capitalUsdcWad:a.stakersCapitalUsdcWad,netIncomeUsdcWad:a.stakersNetIncomeUsdcWad});
  const history=historicalYieldView(ledger(),'2026-11-16',audit.positionCreatedAt,chainIds,true);
  expect(history.point?.timestamp).toBe(now);expect(history.rate).toMatchObject({net:a.stakersNetApy,netApr:a.stakersNetApr,earned:a.grossApy,grossApr:a.grossApr,priceObservedAt:r.timestamp});
  expect(historicalYieldView(ledger(null),'2026-11-16',audit.positionCreatedAt,chainIds,true).rate).toMatchObject({net:null,earned:null,netReason:PRE_IAERO_BASIS_REASON});
  // A START boundary recorded later for a later window is not taken as this window's end.
  const later=ledger();later.snapshots.push({...structuredClone(audit.base),id:'observed-boundary:'+(now+60),timestamp:now+60} as any);
  expect(historicalYieldView(later,'2026-11-16',audit.positionCreatedAt,chainIds,true)).toMatchObject({point:{id:audit.end.id},rate:{net:a.stakersNetApy}});
 });
 it('keeps LIQ APR estimated from the measured income, with or without a recorded capital basis',async()=>{
  const at=audit.readAtMs,boot={registry,liqStakingReady:true,snapshot:{block:'123',timestamp:Math.floor(at/1000),independentProviders:2},metrics:{liqStaking:{totalStaked:(1000000n*E).toString(),paused:false},market:{liqPriceUsdcWad:(E/10n).toString(),liqDecimals:18,readAtMs:at,readProviders:2}}} as any;
  const noForecast=async()=>{throw Error('Forecast not available');};
  for(const s of [ledger(),ledger(null)]){
   const d=report(s),out=await loadLiqYield(boot,{now:at,protocolReport:async()=>d,fetchImpl:noForecast});
   expect(out).toMatchObject({status:'estimated',basis:'observed-protocol-income',weeklyProtocolUsdcWad:audit.reportedEarnedIncomeUsdcWad});expect(out.aprPct).toBeGreaterThan(0);
  }
  // Expired income is still refused.
  const d=report();d.summary.annualised.earnedPriceObservedAt=Math.floor(at/1000)-7201;expect(()=>readProtocolIncome(d,at)).toThrow();
 });
});
