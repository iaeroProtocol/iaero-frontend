import policy from '../../config/protocol-yield.json' with {type:'json'};
import type {AnnualisedYield,YieldAsset} from './yield-model.ts';
import {canonicalYieldUsdc,yieldPriceObservedAt,freshYieldPrice} from './yield-price.ts';
export const YIELD_REPORT_MAX_AGE_MS=900000;
export const SERVER_CLOCK_SKEW_MS=policy.pricing.maxFutureSeconds*1000;
// [DECISION 2026-11-13, owner] "The forecast and LIQ APR accept feed prices up
// to 2 h old. Pending and claim values keep the 30-min rule."
// [FIX 2026-11-26, KW-L02] The recorder now honours this same 2 h (7,200 s)
// window for aligned earned-yield pricing (recordBoundary + D1 carry-forward),
// while pending-asset current estimates use policy.pricing.maxAgeSeconds
// (2,100 s = 35 min) to absorb DeFiLlama's ~30-minute feed refresh jitter
// without false 503 health dips; historical claim valuations stay strictly
// capped at 1,800 s (30 min) in yield-prices.ts / yield-model.ts.
export const EARNED_YIELD_PRICE_MAX_AGE_SECONDS=7200;
export const EXPIRED_YIELD_PRICE_REASON='Price observations expired. Refresh for a current earned-yield estimate.';
type Report={readAtMs:number|null;asOfTimestamp?:number;realised?:{readAtMs:number;windowEnd:number};assets:YieldAsset[];summary:{pendingValueUsdcWad:string|null;pendingPartial:boolean;earnedApy7d:number|null;apyUnavailableReason:string|null;earnedPriceObservedAt?:number|null;annualised?:AnnualisedYield};chainTotals?:{chainId:number;pendingValueUsdcWad:string|null;pendingPartial:boolean}[]};
const key=(a:YieldAsset)=>a.chainId+':'+a.token.toLowerCase();
export function yieldFreshness(report:Report,now=Date.now()){
 const reference=Math.min(report.readAtMs??0,(report.asOfTimestamp??Number.POSITIVE_INFINITY)*1000),priced=report.assets.filter(a=>BigInt(a.amount)>0n&&a.valueUsdcWad!==null&&!canonicalYieldUsdc(a));
 const pendingTimes=priced.map(a=>({asset:a,observedAt:yieldPriceObservedAt(a,reference)!}));
 const fresh=(at:number)=>freshYieldPrice(at,policy.pricing.maxAgeSeconds,policy.pricing.maxFutureSeconds,now/1000);
 const earnedFresh=(at:number)=>freshYieldPrice(at,EARNED_YIELD_PRICE_MAX_AGE_SECONDS,policy.pricing.maxFutureSeconds,now/1000);
 const expired=pendingTimes.filter(p=>!fresh(p.observedAt)),a=report.summary.annualised;
 const declared=a?a.earnedPriceObservedAt:report.summary.earnedPriceObservedAt;
 // Older reports did not bind the aligned ratio time. Their display lifetime
 // conservatively starts at the common observation cutoff, not a later fetch.
 const tokenTime=declared===undefined?Math.min(Math.floor(reference/1000),...pendingTimes.map(p=>p.observedAt)):declared;
 // The iAERO price that values the capital ages under the same 2 h rule as the
 // income's token prices; the older of the two governs every rate.
 const capitalTime=typeof a?.iaeroPriceObservedAt==='number'?a.iaeroPriceObservedAt:null;
 const earnedTime=tokenTime===null?capitalTime:capitalTime===null?tokenTime:Math.min(tokenTime,capitalTime);
 // Measured income alone (LIQ APR) expires with its prices, with or without an APY.
 const earnedValue=a?a.earnedApy??a.earnedIncomeUsdcWad??null:report.summary.earnedApy7d,earnedPriceExpired=earnedValue!==null&&earnedTime!==null&&!earnedFresh(earnedTime);
 const realisedDeadlines=report.realised?[report.realised.readAtMs+YIELD_REPORT_MAX_AGE_MS+1,(report.realised.windowEnd+policy.pricing.maxAgeSeconds)*1000+1]:[];
 const deadlines=[...(report.readAtMs===null?[]:[report.readAtMs+YIELD_REPORT_MAX_AGE_MS+1]),...realisedDeadlines,...pendingTimes.map(p=>(p.observedAt+policy.pricing.maxAgeSeconds)*1000+1),...(earnedTime===null?[]:[(earnedTime+EARNED_YIELD_PRICE_MAX_AGE_SECONDS)*1000+1])].filter(t=>Number.isFinite(t)&&t>now);
 return {earnedPriceObservedAt:earnedTime,pendingPricesExpired:expired.length>0,earnedPriceExpired,priceExpired:expired.length>0||earnedPriceExpired,expiredAssetKeys:expired.map(p=>key(p.asset)),expiredChainIds:[...new Set(expired.map(p=>p.asset.chainId))],nextDeadlineMs:deadlines.length?Math.min(...deadlines):null};
}
export function currentYieldDisplay<T extends Report>(report:T,now=Date.now()){
 const freshness=yieldFreshness(report,now);if(!freshness.priceExpired)return {data:report,...freshness};
 const assets=report.assets.map(a=>freshness.expiredAssetKeys.includes(key(a))?{...a,valueUsdcWad:null}:a),summary={...report.summary};
 if(freshness.pendingPricesExpired){
  const known=assets.filter(a=>a.valueUsdcWad!==null);
  summary.pendingValueUsdcWad=known.length?known.reduce((n,a)=>n+BigInt(a.valueUsdcWad!),0n).toString():null;summary.pendingPartial=true;
 }
 if(freshness.earnedPriceExpired){
  summary.earnedApy7d=null;summary.apyUnavailableReason=EXPIRED_YIELD_PRICE_REASON;
  if(summary.annualised){const a=summary.annualised;summary.annualised={...a,earnedApy:null,earnedIncomeUsdcWad:null,earnedUnavailableReason:EXPIRED_YIELD_PRICE_REASON,qualification:a.receivedApy!==null?a.provisional?'provisional':'verified':'unavailable',...(a.capitalBasis!==undefined?{grossApy:null,grossApr:null,stakersNetApy:null,stakersNetApr:null,stakersNetIncomeUsdcWad:null,stakersCapitalUsdcWad:null,stakersNetUnavailableReason:EXPIRED_YIELD_PRICE_REASON}:{})};}
 }
 const chainTotals=report.chainTotals?.map(c=>{
  if(!freshness.expiredChainIds.includes(c.chainId))return c;
  const known=assets.filter(a=>a.chainId===c.chainId&&a.valueUsdcWad!==null);
  return {...c,pendingValueUsdcWad:known.length?known.reduce((n,a)=>n+BigInt(a.valueUsdcWad!),0n).toString():null,pendingPartial:true};
 });
 return {data:{...report,assets,summary,...(chainTotals?{chainTotals}:{})} as T,...freshness};
}
