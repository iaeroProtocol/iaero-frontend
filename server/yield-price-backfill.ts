import {addValuation,claimValue,effectiveClaim,type YieldClaim,type YieldLedger} from '../src/protocol-data/yield-model.ts';
import {historicalClaimPrice,type PricePolicy} from './yield-prices.ts';

// Selection is pure: only an attempted lookup may advance the persisted cursor.
// A time budget can end before all fifty candidates have been attempted.
export function historicalPriceBatch(state:YieldLedger,limit=50):YieldClaim[]{
 const candidates=state.claims.map(c=>effectiveClaim(state,c)).filter(c=>c.valueUsdcWad===null&&claimValue(state,c)===null&&c.recipientRecognised!==false)
  .sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
 if(!candidates.length||!Number.isInteger(limit)||limit<1)return [];
 const cursor=state.cursors['8453']?.historicalPriceCursor;
 let start=cursor?candidates.findIndex(c=>c.id>cursor):0;if(start<0)start=0;
 const selected=Array.from({length:Math.min(limit,candidates.length)},(_,index)=>candidates[(start+index)%candidates.length]);
 return selected;
}

/** Historical estimates are optional background work. Slow free-price feeds
 * must not hold up actual receipts, current forecasts or the collector lease. */
export async function backfillHistoricalPrices(state:YieldLedger,policy:PricePolicy,
 options:{budgetMs?:number;now?:()=>number;fetchImpl?:typeof fetch}={}){
 const budget=options.budgetMs??20000,now=options.now??Date.now;
 if(!Number.isSafeInteger(budget)||budget<0||budget>60000)throw Error('yield_backfill_budget_invalid');
 if(budget===0)return;
 const deadline=now()+budget,signal=AbortSignal.timeout(budget),fetcher=options.fetchImpl??fetch;
 const boundedFetch:typeof fetch=(input,init)=>fetcher(input,{...init,signal:init?.signal?AbortSignal.any([init.signal,signal]):signal});
 for(const claim of historicalPriceBatch(state)){
  if(now()>=deadline||signal.aborted)break;
  const quote=await historicalClaimPrice(claim,policy,boundedFetch);
  if(quote)addValuation(state,{id:claim.id+':historical',claimId:claim.id,valueUsdcWad:quote.valueUsdcWad,recordedAt:now(),proof:quote.proof});
  if(state.cursors['8453'])state.cursors['8453'].historicalPriceCursor=claim.id;
 }
}
