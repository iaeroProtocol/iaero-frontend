import {describe,expect,it} from 'vitest';
import {backfillHistoricalPrices,historicalPriceBatch} from '../server/yield-price-backfill';
import {addClaim,blankLedger,type YieldClaim} from '../src/protocol-data/yield-model';
import type {PricePolicy} from '../server/yield-prices';

const address='0x'+'22'.repeat(20),hash='0x'+'11'.repeat(32);
const policy:PricePolicy={endpoint:'https://coins.llama.fi',maxAgeSeconds:1800,maxFutureSeconds:300,minConfidence:.8,usdcSource:{id:'coingecko:usd-coin',symbol:'USDC'},assets:[]};
const missing:typeof fetch=async()=>Response.json({coins:{}});
function ledger(count=105){
 const state=blankLedger('position');
 state.cursors['8453']={block:'100',hash,timestamp:1000000,fromBlock:'1',providers:1,complete:true,gauges:[]};
 for(let index=0;index<count;index++)addClaim(state,{id:'claim-'+String(index).padStart(4,'0'),chainId:8453,block:'1',blockHash:hash,timestamp:999000+index,
  transactionHash:hash,logIndex:index,manager:address,recipient:address,token:address,amount:'1',decimals:18,symbol:'TOKEN',kind:'fees',programId:null,
  recipientRecognised:true,valueUsdcWad:null,valuation:'unpriced',providers:1} satisfies YieldClaim);
 return state;
}
describe('bounded historical-price backfill',()=>{
 it('reaches newer claims even when every older lookup keeps failing',async()=>{
  const state=ledger(),original=JSON.stringify(state.claims),first=historicalPriceBatch(state);
  await backfillHistoricalPrices(state,policy,{fetchImpl:missing});const second=historicalPriceBatch(state);
  await backfillHistoricalPrices(state,policy,{fetchImpl:missing});const third=historicalPriceBatch(state);
  expect(first.map(c=>c.id)).toEqual(state.claims.slice(0,50).map(c=>c.id));
  expect(second.map(c=>c.id)).toEqual(state.claims.slice(50,100).map(c=>c.id));
  expect(new Set([...first,...second,...third].map(c=>c.id)).size).toBe(105);
  expect(JSON.stringify(state.claims)).toBe(original);
 });
 it('retains progress across persistence and continues after the prior cursor row is priced or removed',async()=>{
  const state=ledger();await backfillHistoricalPrices(state,policy,{fetchImpl:missing});const restored=structuredClone(state);
  restored.claims=restored.claims.filter(c=>c.id!=='claim-0049');
  expect(historicalPriceBatch(restored)[0].id).toBe('claim-0050');
 });
 it('skips exact-USDC assessments, unrecognised recipients and completed valuations',()=>{
  const facts=ledger(4).claims,state=ledger(0);
  facts.forEach((claim,index)=>addClaim(state,{...claim,...(index===0?{recipientRecognised:false}:{}),...(index===1?{valueUsdcWad:'1'}:{})}));
  state.valuations=[{id:'saved',claimId:state.claims[2].id,valueUsdcWad:'2',recordedAt:1000000000,proof:{} as any}];
  expect(historicalPriceBatch(state).map(c=>c.id)).toEqual(['claim-0003']);
 });
 it('wraps without duplicate work when the budget exceeds the remaining queue',()=>{
  const state=ledger(3);state.cursors['8453'].historicalPriceCursor='claim-0001';
  expect(historicalPriceBatch(state).map(c=>c.id)).toEqual(['claim-0002','claim-0000','claim-0001']);
  expect(historicalPriceBatch(ledger(0))).toEqual([]);
 });
 it('does not skip unattempted claims when the time budget expires partway through a batch',async()=>{
  const state=ledger(6),seen:number[]=[];let clock=0;
  const fetcher:typeof fetch=async input=>{seen.push(Number(new URL(String(input)).pathname.split('/')[3]));clock+=9000;return Response.json({coins:{}});};
  for(let pass=0;pass<3;pass++)await backfillHistoricalPrices(state,policy,{budgetMs:10000,now:()=>clock,fetchImpl:fetcher});
  expect(seen).toEqual([999000,999001,999002,999003,999004,999005]);
  expect(state.cursors['8453'].historicalPriceCursor).toBe('claim-0005');
 });
 it('cancels a stalled feed at the shared budget and preserves the failed attempt for fair resumption',async()=>{
  const state=ledger(2);let aborted=false,calls=0;
  const stalled:typeof fetch=async(_input,init)=>new Promise<Response>((_resolve,reject)=>{
   calls++;const signal=init!.signal!;const stop=()=>{aborted=true;reject(signal.reason);};
   if(signal.aborted)stop();else signal.addEventListener('abort',stop,{once:true});
  });
  await backfillHistoricalPrices(state,policy,{budgetMs:20,fetchImpl:stalled});
  expect(aborted).toBe(true);expect(calls).toBe(1);
  expect(state.cursors['8453'].historicalPriceCursor).toBe('claim-0000');
  expect(historicalPriceBatch(structuredClone(state))[0].id).toBe('claim-0001');
  expect(state.valuations).toEqual([]);
 });
 it('leaves the queue unchanged when no background time is available',async()=>{
  const state=ledger(2),before=JSON.stringify(state);let calls=0;
  await backfillHistoricalPrices(state,policy,{budgetMs:0,fetchImpl:async()=>{calls++;return Response.json({coins:{}});}});
  expect(calls).toBe(0);expect(JSON.stringify(state)).toBe(before);
 });
 it('saves a validated historical valuation without changing its original claim facts',async()=>{
  const state=ledger(1),before=JSON.stringify(state.claims),claim=state.claims[0];
  const quoted:typeof fetch=async()=>Response.json({coins:{'coingecko:usd-coin':{symbol:'USDC',price:1,timestamp:claim.timestamp,confidence:1},['base:'+address]:{symbol:'TOKEN',price:2,timestamp:claim.timestamp,confidence:1}}});
  await backfillHistoricalPrices(state,policy,{fetchImpl:quoted});
  expect(state.valuations).toHaveLength(1);expect(state.valuations![0].valueUsdcWad).toBe('2');expect(JSON.stringify(state.claims)).toBe(before);
 });
});
