import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {Miniflare} from 'miniflare';
import {mkdtemp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import policy from '../config/protocol-yield.json';
import registry from '../config/base.registry.json';
import {createCurrentYieldPricer,finalizePendingPrices} from '../server/yield-current-prices';
import {historicalClaimPrice,HISTORICAL_CLAIM_PRICE_MAX_AGE_SECONDS,type PricePolicy} from '../server/yield-prices';
import {reconcileAlignedPrices,recordBoundary} from '../server/yield-engine';
import {addClaim,addSnapshot,addValuation,blankLedger,summariseYield,type YieldAsset,type YieldClaim} from '../src/protocol-data/yield-model';
import {EARNED_YIELD_PRICE_MAX_AGE_SECONDS,currentYieldDisplay} from '../src/protocol-data/yield-freshness';
import {historyHealth} from '../worker/health';
import {D1YieldStore,type YieldDB} from '../worker/d1-store';
import {marketWorth} from './helpers/iaero-market';

const E18=10n**18n;
const nowSec=1795676000,nowMs=nowSec*1000;
const hash='0x'+'11'.repeat(32);
const boldToken='0x6440f144b7e50d6a8439336510312d2f54beb01d';
const opMsUsd='0x9dabae7274d28a45f0b65bf8ed201a5731492ca0';
const usdcId=policy.pricing.usdcSource.id;
const baseConfig={
 usdc:registry.legacy.USDC,
 weth:registry.legacy.WETH,
 swapper:registry.sweep.swapper,
 quoteEndpoint:'https://quotes.example/api',
 aliases:policy.displayPriceAliases,
 pricing:policy.pricing as PricePolicy,
 market:policy.currentMarketReference,
 markets:policy.currentChainMarketReferences,
};

function llamaFetcher(feedAgeSeconds:number){
 return async(url:string)=>{
  if(!url.includes('coins.llama.fi'))return new Response('',{status:503});
  return Response.json({
   coins:{
    [usdcId]:{symbol:'USDC',price:1,timestamp:nowSec-10,confidence:0.999},
    ['ethereum:'+boldToken]:{symbol:'BOLD',price:1.0004,timestamp:nowSec-feedAgeSeconds,confidence:0.99},
    ['optimism:'+opMsUsd]:{symbol:'msUSD',price:0.81,timestamp:nowSec-feedAgeSeconds,confidence:0.99},
   },
  });
 };
}

describe('KW-L02 yield price TTL separation (pending 35m, earned 2h, historical 30m)',()=>{
 it('keeps pending health healthy and earned APY live across DeFiLlama 1,804s (~30m04s) cadence jitter',async()=>{
  const pendingBold:YieldAsset={chainId:1,token:boldToken,amount:E18.toString(),decimals:18,symbol:'BOLD',valueUsdcWad:null};
  const alignedUnit:YieldAsset={chainId:1,token:boldToken,amount:E18.toString(),decimals:18,symbol:'BOLD',valueUsdcWad:null};
  const pricer=createCurrentYieldPricer(blankLedger('jitter'),baseConfig,{fetchImpl:llamaFetcher(1804) as any,now:()=>nowMs});
  await pricer([pendingBold]);
  await pricer([alignedUnit],{maxAgeSeconds:EARNED_YIELD_PRICE_MAX_AGE_SECONDS});
  expect(pendingBold.valueUsdcWad).not.toBeNull();
  expect(pendingBold.price?.observedAt).toBe(nowSec-1804);
  expect(alignedUnit.valueUsdcWad).toBe(pendingBold.valueUsdcWad);

  const report={
   readAtMs:nowMs,
   asOfTimestamp:nowSec-60,
   summary:{historyComplete:true,independentCoverageComplete:false,pendingPartial:false,earnedApy7d:null,apyUnavailableReason:null,pendingValueUsdcWad:pendingBold.valueUsdcWad},
   assets:[pendingBold],
   errors:[],
  };
  const health=historyHealth(report,{complete:true,readAtMs:nowMs},true,nowMs);
  expect(health.healthy).toBe(true);
  expect(health.pricedPendingComplete).toBe(true);
 });

 it('keeps earned-yield prices live at 50 min while refusing to leak them into pending reward estimates',async()=>{
  const age50Min=3000;
  const pendingBold:YieldAsset={chainId:1,token:boldToken,amount:E18.toString(),decimals:18,symbol:'BOLD',valueUsdcWad:null};
  const alignedBold:YieldAsset={chainId:1,token:boldToken,amount:E18.toString(),decimals:18,symbol:'BOLD',valueUsdcWad:null};
  const pricer=createCurrentYieldPricer(blankLedger('earned-only'),baseConfig,{fetchImpl:llamaFetcher(age50Min) as any,now:()=>nowMs});

  // 1. Pending pass (35 min limit) rejects 50-minute-old feed.
  await pricer([pendingBold]);
  expect(pendingBold.valueUsdcWad).toBeNull();
  expect(pendingBold.price).toBeUndefined();

  // 2. Earned-yield aligned pass (2 h limit) accepts the 50-minute-old feed with its honest timestamp.
  await pricer([alignedBold],{maxAgeSeconds:EARNED_YIELD_PRICE_MAX_AGE_SECONDS});
  expect(alignedBold.valueUsdcWad).not.toBeNull();
  expect(alignedBold.price).toMatchObject({source:'price-feed',observedAt:nowSec-age50Min,carriedForward:false});

  // 3. Subsequent pending pass on the SAME pricer instance refuses the 50-minute-old cached ratio.
  const pendingAfterAligned:YieldAsset={chainId:1,token:boldToken,amount:(2n*E18).toString(),decimals:18,symbol:'BOLD',valueUsdcWad:null};
  await pricer([pendingAfterAligned]);
  expect(pendingAfterAligned.valueUsdcWad).toBeNull();

  // 4. finalizePendingPrices also refuses to pull a 50-minute-old ratio out of the aligned snapshot into pending assets.
  const state=blankLedger('no-leak');
  addSnapshot(state,{
   id:'observed-aligned:'+(nowSec-60),
   timestamp:nowSec-60,
   recordedAt:nowMs,
   backingAero:(1000n*E18).toString(),
   tvlUsdcWad:(1000n*E18).toString(),
   assets:[alignedBold],
   prices:[structuredClone(alignedBold)],
   pendingComplete:false,
   observedComplete:true,
   observationProviders:{1:1},
   chains:[1],
   errors:[],
   iaeroMarket:marketWorth(1000n*E18,nowSec-60),
  });
  const finalized=finalizePendingPrices([pendingBold],state.snapshots,policy.pricing,nowMs);
  expect(finalized.assets[0].valueUsdcWad).toBeNull();
 });

 it('fails closed for earned-yield pricing once a feed exceeds 7,200 s (2 h)',async()=>{
  const alignedBold:YieldAsset={chainId:1,token:boldToken,amount:E18.toString(),decimals:18,symbol:'BOLD',valueUsdcWad:null};
  const pricer=createCurrentYieldPricer(blankLedger('too-old'),baseConfig,{fetchImpl:llamaFetcher(EARNED_YIELD_PRICE_MAX_AGE_SECONDS+1) as any,now:()=>nowMs});
  await pricer([alignedBold],{maxAgeSeconds:EARNED_YIELD_PRICE_MAX_AGE_SECONDS});
  expect(alignedBold.valueUsdcWad).toBeNull();
 });

 it('reconciles split-brain aligned assets and unit prices when a feed refreshes between the two passes',()=>{
  const freshAt=nowSec-5,olderAt=nowSec-2400;
  const assets:YieldAsset[]=[
   {chainId:10,token:opMsUsd,amount:(5n*E18).toString(),decimals:18,symbol:'msUSD',valueUsdcWad:null},
   {chainId:1,token:boldToken,amount:(2n*E18).toString(),decimals:18,symbol:'BOLD',valueUsdcWad:(2n*E18).toString(),price:{source:'price-feed',observedAt:olderAt,reference:'ethereum:'+boldToken,carriedForward:false}},
  ];
  const prices:YieldAsset[]=[
   {chainId:10,token:opMsUsd,amount:E18.toString(),decimals:18,symbol:'msUSD',valueUsdcWad:(81n*E18/100n).toString(),price:{source:'price-feed',observedAt:freshAt,reference:'optimism:'+opMsUsd,carriedForward:false}},
   {chainId:1,token:boldToken,amount:E18.toString(),decimals:18,symbol:'BOLD',valueUsdcWad:null},
  ];
  reconcileAlignedPrices(assets,prices,EARNED_YIELD_PRICE_MAX_AGE_SECONDS,nowSec);
  expect(assets[0].valueUsdcWad).toBe((405n*E18/100n).toString());
  expect(assets[0].price).toEqual(prices[0].price);
  expect(prices[1].valueUsdcWad).toBe(E18.toString());
  expect(prices[1].price).toEqual(assets[1].price);

  // Never copies across mismatched chain/symbol or expired ratios.
  const mismatch:YieldAsset[]=[{chainId:8453,token:opMsUsd,amount:E18.toString(),decimals:18,symbol:'msUSD',valueUsdcWad:null}];
  reconcileAlignedPrices(mismatch,prices,EARNED_YIELD_PRICE_MAX_AGE_SECONDS,nowSec);
  expect(mismatch[0].valueUsdcWad).toBeNull();
 });

 it('keeps stakersNetApy live when recordBoundary reconciles assets from prices after a mid-boundary feed refresh',async()=>{
  const origin=Date.parse(policy.positionCreatedAt)/1000+2*604800,end=origin+395;
  const state=blankLedger('split-brain');
  const asset:YieldAsset={chainId:10,token:opMsUsd,amount:(2n*E18).toString(),decimals:18,symbol:'msUSD',valueUsdcWad:(162n*E18/100n).toString(),price:{source:'price-feed',observedAt:Math.floor(Date.now()/1000)-3000,reference:'optimism:'+opMsUsd,carriedForward:false}};
  const chainIds=policy.chains.map(c=>c.chainId);
  const oldSnapshot={
   id:'aligned:cached',
   timestamp:end,
   recordedAt:Date.now()-60000,
   backingAero:(1000n*E18).toString(),
   tvlUsdcWad:(1000n*E18).toString(),
   assets:[asset],
   prices:[{...asset,amount:E18.toString(),valueUsdcWad:(81n*E18/100n).toString()}],
   pendingComplete:true,
   observedComplete:true,
   observationProviders:Object.fromEntries(chainIds.map(id=>[id,2])),
   chains:chainIds,
   errors:[],
   iaeroMarket:marketWorth(1000n*E18,end),
  };
  addSnapshot(state,oldSnapshot);
  const contexts=policy.chains.map(source=>({source,clients:[{},{}],timestamp:end+10,header:()=>{throw Error('should not reread');},read:()=>{throw Error('should not reread');}}));
  let calls=0;
  const freshAt=Math.floor(Date.now()/1000)-5;
  const pricer=async(rows:YieldAsset[])=>{
   calls++;
   // First pass (assets) misses msUSD; second pass (prices) succeeds 2s later!
   if(calls===2){
    for(const r of rows){r.valueUsdcWad=(82n*E18/100n).toString();r.price={source:'price-feed',observedAt:freshAt,reference:'optimism:'+opMsUsd,carriedForward:false};}
   }
  };
  const updated=await recordBoundary(state,contexts as any,end,{id:oldSnapshot.id,priceAssets:true,pricer});
  expect(updated?.assets[0].valueUsdcWad).toBe((164n*E18/100n).toString());
  expect(updated?.assets[0].price?.observedAt).toBe(freshAt);
  expect(updated?.prices?.[0].price?.observedAt).toBe(freshAt);
 });

 it('keeps historical claim valuations strictly capped at 1,800 s even with a 2,100 s pending window',async()=>{
  expect(policy.pricing.maxAgeSeconds).toBe(2100);
  expect(HISTORICAL_CLAIM_PRICE_MAX_AGE_SECONDS).toBe(1800);
  const rule=policy.pricing.assets.find(a=>a.chainId===1&&a.symbol==='USDT')!;
  const claim:YieldClaim={id:'hist',chainId:1,block:'100',blockHash:hash,timestamp:nowSec,transactionHash:hash,logIndex:0,manager:rule.token,recipient:rule.token,recipientRecognised:true,token:rule.token,amount:'1000000',decimals:6,symbol:'USDT',kind:'fees',programId:null,valueUsdcWad:null,valuation:'unpriced',providers:2};
  const makeFetch=(ts:number)=>async()=>Response.json({coins:{[usdcId]:{symbol:'USDC',price:1,timestamp:nowSec,confidence:0.999},[rule.sources[0].id]:{symbol:'USDT',price:1,timestamp:ts,confidence:0.99}}});

  // 1,801 s older than claim timestamp MUST be rejected (would violate validateValuation <= 1800).
  expect(await historicalClaimPrice(claim,policy.pricing as PricePolicy,makeFetch(nowSec-1801) as any)).toBeNull();

  // Exactly 1,800 s older MUST succeed and pass immutable validateValuation.
  const ok=await historicalClaimPrice(claim,policy.pricing as PricePolicy,makeFetch(nowSec-1800) as any);
  expect(ok).not.toBeNull();
  const state=blankLedger('hist-cap');
  addClaim(state,claim);
  expect(()=>addValuation(state,{id:'v1',claimId:claim.id,valueUsdcWad:ok!.valueUsdcWad,recordedAt:nowMs,proof:ok!.proof})).not.toThrow();
 });
});

describe('D1 2-hour earned-yield carry-forward across recorder restarts',()=>{
 let mf:Miniflare,db:YieldDB,folder:string;
 beforeAll(async()=>{
  folder=await mkdtemp(join(tmpdir(),'iaero-ttl-d1-'));
  mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',compatibilityDate:'2026-07-30',d1Databases:{YIELD_DB:'ttl-test'},d1Persist:folder});
  db=await mf.getD1Database('YIELD_DB') as unknown as YieldDB;
  const sql=(await Promise.all(['0001_yield.sql','0002_claim_assessments.sql'].map(f=>readFile('worker/migrations/'+f,'utf8')))).join('\n');
  for(const s of sql.split(/;\s*\n/).filter(x=>x.trim()))await db.exec(s+';');
 },30000);
 afterAll(async()=>{await mf?.dispose();});

 it('retains 45-minute priced snapshots in D1 for earned-yield carry-forward without leaking into pending estimates',async()=>{
  const pos='ttl-carry-forward',age45m=2700,startTs=nowSec-604800,endTs=nowSec-60;
  const store=new D1YieldStore(db,pos,'writer',()=>nowMs);
  store.prepare(startTs,[1]);
  await store.acquire();
  const savedPrice={source:'price-feed' as const,observedAt:nowSec-age45m,reference:'ethereum:'+boldToken,carriedForward:false};
  await store.update(async s=>{
   s.cursors['1']={block:'100',hash,timestamp:endTs,fromBlock:'1',providers:2,complete:true,gauges:[]};
   addSnapshot(s,{id:'boundary:'+startTs,timestamp:startTs,recordedAt:nowMs-600000,backingAero:(1000n*E18).toString(),tvlUsdcWad:(1000n*E18).toString(),assets:[],pendingComplete:true,observedComplete:true,observationProviders:{1:2},chains:[1],errors:[]});
   // Priced 45 minutes ago (older than 35m pending limit, within 2h earned limit).
   addSnapshot(s,{id:'observed-aligned:'+(endTs-age45m),timestamp:endTs-age45m,recordedAt:nowMs-age45m*1000,backingAero:(1000n*E18).toString(),tvlUsdcWad:(1000n*E18).toString(),assets:[{chainId:1,token:boldToken,amount:E18.toString(),decimals:18,symbol:'BOLD',valueUsdcWad:E18.toString(),price:savedPrice}],prices:[{chainId:1,token:boldToken,amount:E18.toString(),decimals:18,symbol:'BOLD',valueUsdcWad:E18.toString(),price:savedPrice}],pendingComplete:true,observedComplete:true,observationProviders:{1:2},chains:[1],errors:[],iaeroMarket:marketWorth(1000n*E18,endTs-age45m)});
   // Older than 2 hours (>7200s): should still be projected to assets: [].
   addSnapshot(s,{id:'observed-aligned:'+(endTs-8000),timestamp:endTs-8000,recordedAt:nowMs-8000*1000,backingAero:(1000n*E18).toString(),tvlUsdcWad:(1000n*E18).toString(),assets:[{chainId:1,token:boldToken,amount:E18.toString(),decimals:18,symbol:'BOLD',valueUsdcWad:E18.toString(),price:{...savedPrice,observedAt:nowSec-8000}}],pendingComplete:true,observedComplete:true,observationProviders:{1:2},chains:[1],errors:[]});
   addClaim(s,{id:'c1',chainId:1,block:'99',blockHash:hash,timestamp:endTs-120,transactionHash:hash,logIndex:0,manager:boldToken,recipient:boldToken,recipientRecognised:true,token:boldToken,amount:(10n*E18).toString(),decimals:18,symbol:'BOLD',kind:'fees',programId:null,valueUsdcWad:null,valuation:'unpriced',providers:2});
  });
  await store.release();

  const reader=new D1YieldStore(db,pos,'reader',()=>nowMs);
  reader.prepare(startTs,[1]);
  const loaded=await reader.load();
  expect(loaded.snapshots.find(s=>s.id==='observed-aligned:'+(endTs-age45m))?.prices).toHaveLength(1);
  expect(loaded.snapshots.find(s=>s.id==='observed-aligned:'+(endTs-8000))?.assets).toHaveLength(0);

  // Feed is completely offline (503).
  const offline=async()=>new Response('',{status:503});
  const pricer=createCurrentYieldPricer(loaded,baseConfig,{fetchImpl:offline as any,now:()=>nowMs});
  const pendingBold:YieldAsset={chainId:1,token:boldToken,amount:E18.toString(),decimals:18,symbol:'BOLD',valueUsdcWad:null};
  const earnedBold:YieldAsset={chainId:1,token:boldToken,amount:E18.toString(),decimals:18,symbol:'BOLD',valueUsdcWad:null};
  await pricer([pendingBold]);
  await pricer([earnedBold],{maxAgeSeconds:EARNED_YIELD_PRICE_MAX_AGE_SECONDS});
  expect(pendingBold.valueUsdcWad).toBeNull();
  expect(earnedBold.valueUsdcWad).toBe(E18.toString());
  expect(earnedBold.price).toEqual({...savedPrice,carriedForward:true});

  // End-to-end summary + currentYieldDisplay keeps stakersNetApy live with 45-min carried-forward price!
  addSnapshot(loaded,{id:'aligned:'+endTs,timestamp:endTs,recordedAt:nowMs,backingAero:(1000n*E18).toString(),tvlUsdcWad:(1000n*E18).toString(),assets:[],prices:[earnedBold],pendingComplete:true,observedComplete:true,observationProviders:{1:2},chains:[1],errors:[],iaeroMarket:marketWorth(1000n*E18,endTs)});
  const summary=summariseYield(loaded,endTs,[1],policy.economicAssetAliases,{startedAt:startTs});
  expect(summary.annualised.earnedIncomeUsdcWad).toBe((10n*E18).toString());
  expect(summary.annualised.stakersNetApy).toBeGreaterThan(0);
  expect(summary.annualised.earnedPriceObservedAt).toBe(nowSec-age45m);
  const display=currentYieldDisplay({readAtMs:nowMs,asOfTimestamp:endTs,assets:[],summary},nowMs);
  expect(display.earnedPriceExpired).toBe(false);
  expect(display.data.summary.annualised.stakersNetApy).toBe(summary.annualised.stakersNetApy);
 });
});
