import {it,expect} from 'vitest';
import {currentYieldDisplay,yieldFreshness,EARNED_YIELD_PRICE_MAX_AGE_SECONDS,EXPIRED_YIELD_PRICE_REASON} from '../src/protocol-data/yield-freshness';
import {annualisedApy,blankLedger,addSnapshot,addClaim,addValuation,summariseYield,type AnnualisedYield,type YieldAsset} from '../src/protocol-data/yield-model';
import {validateYieldReport} from '../src/protocol-data/validate-report';
import {yieldPriceNote} from '../src/protocol-data/yield-display';
import {yieldPriceObservedAt} from '../src/protocol-data/yield-price';
import policy from '../config/protocol-yield.json';
import {marketWorth} from './helpers/iaero-market';
const now=1800000000000,E=10n**18n,token='0x'+'11'.repeat(20),hash='0x'+'22'.repeat(32),end=now/1000-600,seconds=5*86400;
const PENDING_MAX_AGE=policy.pricing.maxAgeSeconds;
const asset=(time:number,patch:Partial<YieldAsset>={}):YieldAsset=>({chainId:8453,token,amount:E.toString(),decimals:18,symbol:'TOKEN',valueUsdcWad:E.toString(),price:{source:'market-reference',observedAt:time,reference:'base:'+token,carriedForward:true},...patch});
const annualised=(time:number|null):AnnualisedYield=>({windowStart:end-seconds,windowEnd:end,windowSeconds:seconds,provisional:true,qualification:'provisional',unverifiedChainIds:[],earnedApy:annualisedApy(E,1000n*E,seconds),receivedApy:0,earnedIncomeUsdcWad:E.toString(),receivedIncomeUsdcWad:'0',capitalUsdcWad:(1000n*E).toString(),earnedUnavailableReason:null,receivedUnavailableReason:null,earnedPriceObservedAt:time});
function report(time=now/1000-(PENDING_MAX_AGE-60)){return {positionId:'1584',asOfTimestamp:end,readAtMs:now,summary:{annualised:annualised(time),historyComplete:true,pendingValueUsdcWad:E.toString(),pendingPartial:false,receivedValueUsdcWad:'0',receivedPartial:false,earnedApy7d:null,receivedApy7d:null,apyUnavailableReason:null as string|null},chains:[{chainId:8453,name:'Base',providers:2,status:'verified'}],assets:[asset(time)],claims:[],storedClaims:0,storedObservations:2,chainTotals:[{chainId:8453,pendingValueUsdcWad:E.toString(),pendingPartial:false},{chainId:1,pendingValueUsdcWad:'123',pendingPartial:false}]};}
// [DECISION 2026-11-13, owner] & [FIX 2026-11-26, KW-L02]: Pending values use
// 35-min (2,100 s) price window; earned (forecast) APY accepts up to 2 h (7,200 s).
it('expires prices at their original deadline while the report is still fresh and preserves received income',()=>{const r=report(),before=JSON.stringify(r);expect(currentYieldDisplay(r,now+60000).priceExpired).toBe(false);const pending=currentYieldDisplay(r,now+60001);expect(pending.priceExpired).toBe(true);expect(pending.data.summary.pendingValueUsdcWad).toBeNull();expect(pending.earnedPriceExpired).toBe(false);expect(pending.data.summary.annualised.earnedApy).toBe(r.summary.annualised.earnedApy);const view=currentYieldDisplay(r,now+(EARNED_YIELD_PRICE_MAX_AGE_SECONDS-(PENDING_MAX_AGE-60))*1000+1);expect(view.earnedPriceExpired).toBe(true);expect(view.data.summary.annualised.earnedApy).toBeNull();expect(view.data.summary.annualised.earnedUnavailableReason).toBe(EXPIRED_YIELD_PRICE_REASON);expect(view.data.summary.annualised.receivedApy).toBe(0);expect(view.data.summary.receivedValueUsdcWad).toBe('0');expect(view.data.chainTotals[1].pendingValueUsdcWad).toBe('123');expect(JSON.stringify(r)).toBe(before);});
it('schedules the price deadline before the next poll or report-expiry deadline',()=>{expect(yieldFreshness(report(),now).nextDeadlineMs).toBe(now+60001);expect(yieldFreshness(report(),now+60001).nextDeadlineMs).toBe(now+900001);});
it('does not expire fresh aligned APY evidence just because a distinct pending quote expired',()=>{const r=report(now/1000-PENDING_MAX_AGE-1);r.summary.annualised.earnedPriceObservedAt=now/1000;const v=currentYieldDisplay(r,now);expect(v.pendingPricesExpired).toBe(true);expect(v.earnedPriceExpired).toBe(false);expect(v.data.summary.annualised.earnedApy).toBe(r.summary.annualised.earnedApy);});
it('expires an aligned or fully-claimed-token APY ratio independently of current pending prices',()=>{const r=report(now/1000);r.summary.annualised.earnedPriceObservedAt=now/1000-EARNED_YIELD_PRICE_MAX_AGE_SECONDS-1;const v=currentYieldDisplay(r,now);expect(v.earnedPriceExpired).toBe(true);expect(v.pendingPricesExpired).toBe(false);expect(v.data.summary.pendingValueUsdcWad).toBe(E.toString());expect(v.data.summary.annualised.receivedApy).toBe(0);});
it('restores the original display when a new successful price observation arrives',()=>{const old=report(now/1000-PENDING_MAX_AGE-1);expect(currentYieldDisplay(old,now).priceExpired).toBe(true);const fresh=report(now/1000);expect(currentYieldDisplay(fresh,now).data).toBe(fresh);expect(currentYieldDisplay(fresh,now).priceExpired).toBe(false);});
it('does not apply market-price expiry to canonical USDC or a return requiring no expiring price',()=>{const r=report(now/1000-3600),usdc=policy.chains.find(c=>c.chainId===8453)!.usdc!;r.assets=[asset(now/1000-3600,{token:usdc,decimals:6,symbol:'USDC'})];r.summary.annualised.earnedPriceObservedAt=null;expect(currentYieldDisplay(r,now).priceExpired).toBe(false);});
it('bounds legacy reports by their observation cutoff instead of treating a later fetch as a fresh price',()=>{const r=report(now/1000);delete (r.summary.annualised as any).earnedPriceObservedAt;r.asOfTimestamp=now/1000-EARNED_YIELD_PRICE_MAX_AGE_SECONDS-1;r.assets=[];expect(currentYieldDisplay(r,now).earnedPriceExpired).toBe(true);r.asOfTimestamp=now/1000-EARNED_YIELD_PRICE_MAX_AGE_SECONDS;expect(currentYieldDisplay(r,now).earnedPriceExpired).toBe(false);});
it.each([-1,now/1000+120])('rejects invalid earned-price timestamp %s in public reports',time=>{const r=report();r.readAtMs=Date.now();r.summary.annualised.earnedPriceObservedAt=time<0?time:Math.floor(Date.now()/1000)+120;expect(()=>validateYieldReport(r)).toThrow('Yield report unavailable');});
it('binds earned APY to the actual unit ratio used for a fully claimed token',()=>{const s=blankLedger('proof'),at=now/1000,sourceTime=at-1700;s.cursors[8453]={block:'1',hash,timestamp:at,fromBlock:'0',providers:2,complete:true,gauges:[]};for(const [id,timestamp] of [['start',at-seconds],['end',at]] as const)addSnapshot(s,{id,timestamp,recordedAt:now,backingAero:'1000',tvlUsdcWad:(1000n*E).toString(),assets:[],pendingComplete:true,chains:[8453],errors:[],iaeroMarket:marketWorth(1000n*E,timestamp)});const c={id:'claimed',chainId:8453,block:'1',blockHash:hash,timestamp:at-100,transactionHash:hash,logIndex:1,manager:token,recipient:token,token,amount:E.toString(),decimals:18,symbol:'TOKEN',kind:'fees' as const,programId:null,valueUsdcWad:null,valuation:'unpriced' as const,providers:2};addClaim(s,c);addValuation(s,{id:'price',claimId:c.id,valueUsdcWad:E.toString(),recordedAt:now,proof:{source:'base:'+token,timestamp:c.timestamp,confidence:.99,priceUsdWad:E.toString(),usdcSource:'coingecko:usd-coin',usdcTimestamp:c.timestamp,usdcPriceUsdWad:E.toString(),kind:'historical-estimate'}});s.snapshots[1].prices=[asset(sourceTime,{valueUsdcWad:(2n*E).toString()})];const out=summariseYield(s,at,[8453],{},{startedAt:at-seconds}).annualised;expect(out.earnedPriceObservedAt).toBe(sourceTime);expect(out.earnedIncomeUsdcWad).toBe((2n*E).toString());expect(out.receivedIncomeUsdcWad).toBe(E.toString());});
it('does not let an unused stale ratio expire a zero token-growth return',()=>{const s=blankLedger('unchanged'),at=now/1000;s.cursors[8453]={block:'1',hash,timestamp:at,fromBlock:'0',providers:2,complete:true,gauges:[]};for(const [id,timestamp] of [['start',at-seconds],['end',at]] as const)addSnapshot(s,{id,timestamp,recordedAt:now,backingAero:'1000',tvlUsdcWad:(1000n*E).toString(),assets:[asset(at-3600)],pendingComplete:true,chains:[8453],errors:[],iaeroMarket:marketWorth(1000n*E,timestamp)});const out=summariseYield(s,at,[8453],{},{startedAt:at-seconds}).annualised;expect(out.earnedApy).toBe(0);expect(out.earnedPriceObservedAt).toBeNull();});

// Release B, F1 [DECISION 2026-11-13, owner]: 2 h for the earned price, 30 min for pending prices.
it('keeps the earned APY with a 40-minute price, blanks it after 7,200 s, and still expires a 40-minute pending price',()=>{
 const r=report(now/1000-2400),v=currentYieldDisplay(r,now);
 expect(v.earnedPriceExpired).toBe(false);expect(v.data.summary.annualised.earnedApy).toBe(r.summary.annualised.earnedApy);
 expect(v.pendingPricesExpired).toBe(true);expect(v.data.assets[0].valueUsdcWad).toBeNull();expect(v.data.summary.pendingPartial).toBe(true);expect(yieldPriceNote(r.assets,now/1000)).toContain('expired');
 r.summary.annualised.earnedPriceObservedAt=now/1000-EARNED_YIELD_PRICE_MAX_AGE_SECONDS;expect(currentYieldDisplay(r,now).earnedPriceExpired).toBe(false);
 r.summary.annualised.earnedPriceObservedAt=now/1000-EARNED_YIELD_PRICE_MAX_AGE_SECONDS-1;const gone=currentYieldDisplay(r,now);
 expect(gone.earnedPriceExpired).toBe(true);expect(gone.data.summary.annualised.earnedApy).toBeNull();expect(gone.data.summary.annualised.earnedUnavailableReason).toBe(EXPIRED_YIELD_PRICE_REASON);
 expect(EARNED_YIELD_PRICE_MAX_AGE_SECONDS).toBe(7200);expect(policy.pricing.maxAgeSeconds).toBe(2100);
});
it('schedules the earned-price deadline at 7,200 s',()=>{const r=report(now/1000-7000);r.assets=[];expect(yieldFreshness(r,now).nextDeadlineMs).toBe(now+200001);});
it('labels expired provenance using the same current time as the display projection',()=>{const r=report();expect(yieldPriceNote(r.assets,now/1000)).toContain('saved prices observed');expect(yieldPriceNote(r.assets,(now+60001)/1000)).toContain('expired');});

it('does not turn missing legacy observation time into non-expiring price provenance',()=>{expect(yieldPriceObservedAt(asset(now/1000,{price:undefined}),Number.NaN)).toBe(0);});

it('keeps canonical USDC and fresh token values when another pending token price expires',()=>{
 const r=report(now/1000-PENDING_MAX_AGE-1),usdc=policy.chains[0].usdc!;
 r.assets.push(asset(now/1000-3600,{token:usdc,decimals:6,symbol:'USDC',amount:'2000000',valueUsdcWad:(2n*E).toString()}));
 r.assets.push(asset(now/1000,{token:'0x'+'33'.repeat(20),valueUsdcWad:(3n*E).toString()}));
 r.summary.pendingValueUsdcWad=(6n*E).toString();r.chainTotals[0].pendingValueUsdcWad=(6n*E).toString();
 const before=JSON.stringify(r),view=currentYieldDisplay(r,now);
 expect(view.data.summary.pendingValueUsdcWad).toBe((5n*E).toString());expect(view.data.summary.pendingPartial).toBe(true);
 expect(view.data.chainTotals[0].pendingValueUsdcWad).toBe((5n*E).toString());expect(view.data.chainTotals[0].pendingPartial).toBe(true);
 // Release B, F1: the 36-minute earned price still serves the earned APY (2 h rule).
 expect(view.data.assets[0].valueUsdcWad).toBeNull();expect(view.data.summary.annualised.earnedApy).toBe(r.summary.annualised.earnedApy);expect(JSON.stringify(r)).toBe(before);
});
it('keeps a genuinely known zero subtotal distinct from no priced values',()=>{
 const r=report(now/1000-PENDING_MAX_AGE-1);r.assets.push(asset(now/1000,{token:'0x'+'33'.repeat(20),valueUsdcWad:'0'}));
 expect(currentYieldDisplay(r,now).data.summary.pendingValueUsdcWad).toBe('0');
});
