import {describe,it,expect} from 'vitest';
import {addClaim,addSnapshot,annualisedApy,blankLedger,summariseYield,validateLedger,WEEK,type YieldAsset,type YieldSnapshot,type YieldClaim} from '../src/protocol-data/yield-model';
import policy from '../config/protocol-yield.json';
import {marketWorth} from './helpers/iaero-market';
const DAY=86400,now=1793100000,E=10n**18n,token='0x'+'22'.repeat(20),hash='0x'+'11'.repeat(32);
function ledger(days=3,ids=[8453],single=false){
 const s=blankLedger('test'),providers=Object.fromEntries(ids.map(id=>[id,id===4663&&single?1:2]));
 for(const id of ids)s.cursors[id]={block:'1',hash,timestamp:now,fromBlock:'0',providers:providers[id],complete:true,gauges:[]};
 const point=(id:string,timestamp:number):YieldSnapshot=>({id,timestamp,recordedAt:now*1000,backingAero:'1000',tvlUsdcWad:(1000n*E).toString(),assets:[],pendingComplete:!single,observedComplete:true,observationProviders:providers,chains:ids,errors:[],iaeroMarket:marketWorth(1000n*E,timestamp)});
 addSnapshot(s,point('start',now-days*DAY));addSnapshot(s,point('end',now));return s;
}
const asset=(amount:number,id=8453,value=amount):YieldAsset=>({chainId:id,token,amount:BigInt(amount*1000000).toString(),decimals:6,symbol:'USDC',valueUsdcWad:(BigInt(value)*E).toString()});
const result=(s:ReturnType<typeof ledger>,days=3)=>summariseYield(s,now,Object.keys(s.cursors).map(Number),{},{startedAt:now-days*DAY});
function receipt(s:ReturnType<typeof ledger>,amount=1,id=8453,patch:Partial<YieldClaim>={}){addClaim(s,{id:'claim:'+id,chainId:id,block:'1',blockHash:hash,timestamp:now-1,transactionHash:hash,logIndex:id,manager:token,recipient:token,token,amount:BigInt(amount*1000000).toString(),decimals:6,symbol:'USDC',kind:'fees',programId:null,valueUsdcWad:(BigInt(amount)*E).toString(),valuation:'exact-usdc',providers:s.cursors[id].providers,...patch});}
describe('annualised observed-window income',()=>{
 it.each([3,7])('uses the freshest ratio under reviewed ETH/WETH aliases across %i days without rewriting quantities or history',days=>{
  const s=ledger(days),native='0x'+'00'.repeat(20),wrapped=policy.economicAssetAliases['8453:'+native as keyof typeof policy.economicAssetAliases].split(':')[1];
  const row=(token:string,amount:bigint,value:bigint,age:number):YieldAsset=>({chainId:8453,token,amount:amount.toString(),decimals:18,symbol:token===native?'ETH':'WETH',valueUsdcWad:value.toString(),price:{source:'price-feed',observedAt:now-age,reference:'approved:'+token,carriedForward:false}});
  s.snapshots[1].prices=[row(wrapped,E,4n*E,10),row(native,E,E,1700)];
  s.snapshots[1].assets=[row(native,2n*E,2n*E,1700),row(wrapped,E,2n*E,900)];
  const original=JSON.stringify(s),r=summariseYield(s,now,[8453],policy.economicAssetAliases,{startedAt:now-days*DAY});
  expect(r.annualised.earnedIncomeUsdcWad).toBe((12n*E).toString());expect(r.annualised.earnedPriceObservedAt).toBe(now-10);
  expect(r.annualised.receivedIncomeUsdcWad).toBe('0');expect(JSON.stringify(s)).toBe(original);
  s.snapshots[1].prices.reverse();s.snapshots[1].assets.reverse();
  expect(summariseYield(s,now,[8453],policy.economicAssetAliases,{startedAt:now-days*DAY}).annualised.earnedApy).toBe(r.annualised.earnedApy);
  if(days===7){expect(r.earnedApy7d).toBe(r.annualised.earnedApy);expect(r.earnedPriceObservedAt).toBe(now-10);}
 });
 it('does not let an older pending ratio overwrite a newer unit price for the exact token',()=>{
  const s=ledger();s.snapshots[1].assets=[{...asset(2,8453,6),price:{source:'market-reference',observedAt:now-1700,reference:'old',carriedForward:true}}];
  s.snapshots[1].prices=[{...asset(1,8453,2),price:{source:'price-feed',observedAt:now-10,reference:'new',carriedForward:false}}];
  expect(result(s).annualised).toMatchObject({earnedIncomeUsdcWad:(4n*E).toString(),earnedPriceObservedAt:now-10});
 });
 it('preserves unprovenanced legacy row and equal-age pending precedence',()=>{
  const s=ledger();s.snapshots[1].assets=[asset(2,8453,6)];s.snapshots[1].prices=[asset(1,8453,2)];
  expect(result(s).annualised.earnedIncomeUsdcWad).toBe((6n*E).toString());
 });
 it.each([3,7])('keeps earned yield neutral through a harvest with unpriced receipt-time values over %i days',days=>{
  const s=ledger(days);s.snapshots[0].assets=[asset(4)];s.snapshots[1].assets=[asset(6,8453,12)];s.snapshots[1].prices=[asset(1,8453,2)];const before=result(s,days);
  s.snapshots[1].assets=[];receipt(s,6,8453,{valueUsdcWad:null,valuation:'unpriced'});const original=JSON.stringify(s),after=result(s,days);
  expect(after.annualised.earnedApy).toBe(before.annualised.earnedApy);expect(after.annualised.earnedIncomeUsdcWad).toBe((4n*E).toString());expect(after.annualised.earnedUnavailableReason).toBeNull();expect(after.annualised.receivedApy).toBeNull();expect(after.annualised.receivedIncomeUsdcWad).toBeNull();expect(after.annualised.receivedUnavailableReason).toContain('claim-time');expect(after.receivedValueUsdcWad).toBe('0');expect(after.receivedPartial).toBe(true);expect(JSON.stringify(s)).toBe(original);
  if(days===7){expect(after.earnedApy7d).toBe(before.earnedApy7d);expect(after.earnedApy7d).toBeGreaterThan(0);expect(after.receivedApy7d).toBeNull();}
 });
 it('reconciles all chains provisionally without using unpriced historical receipts as current prices',()=>{
  const s=ledger(7,[8453,1,4663,42161],true);s.snapshots[1].assets=[asset(1),asset(2,1),asset(3,42161)];s.snapshots[1].prices=[asset(1,4663,2)];receipt(s,4,4663,{valueUsdcWad:null,valuation:'unpriced'});
  const a=result(s,7).annualised;expect(a.qualification).toBe('provisional');expect(a.unverifiedChainIds).toEqual([4663]);expect(a.earnedIncomeUsdcWad).toBe((14n*E).toString());expect(a.receivedApy).toBeNull();expect(a.earnedApy).toBeGreaterThan(0);
  s.snapshots[1].prices=[];const missing=result(s,7).annualised;expect(missing.earnedApy).toBeNull();expect(missing.earnedUnavailableReason).toContain('current USDC price');expect(missing.receivedUnavailableReason).toContain('claim-time');
 });
 it('keeps a genuine zero earned return after harvesting only pre-window accrual',()=>{const s=ledger();s.snapshots[0].assets=[asset(4)];s.snapshots[1].prices=[asset(1)];receipt(s,4,8453,{valueUsdcWad:null,valuation:'unpriced'});const a=result(s).annualised;expect(a.earnedApy).toBe(0);expect(a.earnedIncomeUsdcWad).toBe('0');expect(a.receivedApy).toBeNull();});
 it.each([3,7])('keeps recipient verification separate from missing historical prices over %i days',days=>{const s=ledger(days);s.snapshots[1].prices=[asset(1)];receipt(s,4,8453,{recipientRecognised:false,valueUsdcWad:null,valuation:'unpriced'});const r=result(s,days);expect(r.annualised.earnedApy).toBeNull();expect(r.annualised.receivedApy).toBeNull();expect(r.annualised.earnedUnavailableReason).toContain('recipients');if(days===7)expect(r.earnedApy7d).toBeNull();});
 it.each([1,2,3,4,5,6])('annualises %i days of unclaimed earnings without inventing a weekly observation',days=>{
  const s=ledger(days);s.snapshots[1].assets=[asset(10)];const out=result(s,days);
  expect(out.earnedApy7d).toBeNull();expect(out.receivedApy7d).toBeNull();
  expect(out.annualised).toMatchObject({windowSeconds:days*DAY,windowStart:now-days*DAY,windowEnd:now,earnedIncomeUsdcWad:(10n*E).toString(),receivedIncomeUsdcWad:'0',provisional:true,qualification:'provisional'});
  expect(out.annualised.earnedApy).toBeCloseTo((1.01**(365/days)-1)*100,9);expect(out.annualised.receivedApy).toBe(0);
 });
 it('uses the exact elapsed seconds for a partial day',()=>{const s=ledger(.5);s.snapshots[1].assets=[asset(1)];const out=result(s,.5).annualised;expect(out.windowSeconds).toBe(43200);expect(out.earnedApy).toBeCloseTo((1.001**730-1)*100,9);});
 it('includes all allocated chains in the explicit single-provider estimate',()=>{const s=ledger(3,[8453,1,4663],true);s.snapshots[1].assets=[asset(4),asset(2,1),asset(1,4663)];const out=result(s);expect(out.annualised.earnedIncomeUsdcWad).toBe((7n*E).toString());expect(out.annualised.unverifiedChainIds).toEqual([4663]);expect(out.annualised.qualification).toBe('provisional');expect(out.earnedApy7d).toBeNull();validateLedger(s,'test');});
 it('counts a claim once as pending income moves into receipt history',()=>{const s=ledger();s.snapshots[0].assets=[asset(1)];s.snapshots[1].assets=[asset(4)];const before=result(s).annualised.earnedApy;s.snapshots[1].assets=[asset(3)];receipt(s);const after=result(s).annualised;expect(after.earnedApy).toBe(before);expect(after.earnedIncomeUsdcWad).toBe((3n*E).toString());expect(after.receivedIncomeUsdcWad).toBe(E.toString());});
 it('counts token growth, not a rise in the price of an unchanged balance',()=>{const s=ledger();s.snapshots[0].assets=[asset(1)];s.snapshots[1].assets=[asset(1,8453,2)];expect(result(s).annualised.earnedApy).toBe(0);});
 it('retains receipt-time values independently of current token prices',()=>{const s=ledger();receipt(s);s.snapshots[1].assets=[asset(1,8453,9)];expect(result(s).annualised.receivedIncomeUsdcWad).toBe(E.toString());});
 it('automatically uses an exact rolling week once seven days are available',()=>{const s=ledger(10);addSnapshot(s,{...s.snapshots[0],id:'week',timestamp:now-WEEK});s.snapshots[1].assets=[asset(10)];const out=result(s,10);expect(out.annualised.windowSeconds).toBe(WEEK);expect(out.annualised.provisional).toBe(false);expect(out.annualised.earnedApy).toBe(out.earnedApy7d);expect(out.annualised.qualification).toBe('verified');});
 it('keeps a single-provider rolling week provisional',()=>{const s=ledger(7,[8453,1,4663],true);s.snapshots[1].assets=[asset(1,4663)];const out=result(s,7);expect(out.annualised.windowSeconds).toBe(WEEK);expect(out.annualised.provisional).toBe(true);expect(out.earnedApy7d).toBeNull();});
 it('does not promote a recorded one-provider boundary when current providers increase',()=>{const s=ledger(7,[8453,4663],true);s.cursors[4663].providers=2;s.snapshots[1]={...s.snapshots[1],pendingComplete:true,observationProviders:{8453:2,4663:2},assets:[asset(1,4663)]};expect(result(s,7).annualised.unverifiedChainIds).toEqual([4663]);addSnapshot(s,{...s.snapshots[0],id:'independent-start',pendingComplete:true,observationProviders:{8453:2,4663:2}});expect(result(s,7).annualised.qualification).toBe('verified');});
 it('does not silently substitute a nearby start or a stale ending observation',()=>{const s=ledger();s.snapshots[0].timestamp--;expect(result(s).annualised.earnedApy).toBeNull();s.snapshots[0].timestamp++;s.snapshots[1].timestamp--;expect(result(s).annualised.earnedApy).toBeNull();});
 it('refuses partial chain coverage and backing changes',()=>{const s=ledger(3,[8453,4663],true);s.snapshots[1].assets=[asset(1)];s.cursors[4663].complete=false;expect(result(s).annualised.earnedApy).toBeNull();s.cursors[4663].complete=true;s.snapshots[1].backingAero='1001';expect(result(s).annualised.earnedApy).toBeNull();});
 it('keeps an unpriced or unreconciled earned return unavailable',()=>{const s=ledger();s.snapshots[1].assets=[{...asset(1),valueUsdcWad:null}];expect(result(s).annualised.earnedApy).toBeNull();s.snapshots[0].assets=[asset(2)];s.snapshots[1].assets=[asset(1)];expect(result(s).annualised.earnedUnavailableReason).toContain('reconciliation');});
 it('does not invent an observation interval or divide by zero',()=>{const s=ledger();s.snapshots=[s.snapshots[1]];expect(result(s).annualised.earnedApy).toBeNull();expect(annualisedApy(1n,0n,DAY)).toBeNull();expect(annualisedApy(1n,1n,0)).toBeNull();expect(annualisedApy(-1n,1n,DAY)).toBeNull();expect(annualisedApy(2n**255n,1n,1)).toBeNull();});
 it('does not truncate a positive tiny return into a zero',()=>{expect(annualisedApy(1n,10n**30n,DAY)).toBeGreaterThan(0);});
 it('starts at the first complete priced observation when earlier data was unavailable',()=>{const s=ledger();s.snapshots[0].tvlUsdcWad=null;const first={...s.snapshots[1],id:'first-good',timestamp:now-DAY,assets:[asset(1)]};addSnapshot(s,first);s.snapshots[1].assets=[asset(2)];const out=result(s).annualised;expect(out.windowSeconds).toBe(DAY);expect(out.earnedIncomeUsdcWad).toBe(E.toString());});
 it('rejects contradictory stored observation provenance',()=>{const s=ledger(3,[8453,4663],true);s.snapshots[0].pendingComplete=true;expect(()=>validateLedger(s,'test')).toThrow('provenance');});
});
