import {it,expect} from 'vitest';
import registry from '../config/base.registry.json';
import policy from '../config/protocol-yield.json';
import {recordBoundary,sharedYieldWindowStart} from '../server/yield-engine';
import {blankLedger} from '../src/protocol-data/yield-model';
import {EARNED_YIELD_PRICE_MAX_AGE_SECONDS} from '../src/protocol-data/yield-freshness';
it('starts the short all-chain window at the latest verified chain-history origin',()=>{expect(sharedYieldWindowStart(1792631969,1793082433,[1792631969,1792635131,1792635128])).toEqual({origin:1792635131,start:1792635131});});
it('switches to the exact rolling week after that common origin has a full week',()=>{const origin=1792635131,end=origin+604800+123;expect(sharedYieldWindowStart(1792631969,end,[1792631969,origin,1792635128])).toEqual({origin,start:end-604800});});
it('reads faster chains back to the shared finalized cutoff instead of including future reward state',async()=>{
 const origin=Date.parse(policy.positionCreatedAt)/1000+2*604800,at:number[]=[],E18=10n**18n;
 const contexts=policy.chains.map((source,i)=>({source:{...source,historyFromBlock:'0',seedGauges:[]},clients:[{},{}],block:BigInt(200+i*10),timestamp:origin+200+i*10,header:async(n:bigint)=>({timestamp:BigInt(origin)+n,hash:'0x'+'11'.repeat(32)}),read:async(address:string,signature:string,_args:unknown[],block:bigint)=>{const fn=signature.match(/^function (\w+)/)![1];at.push(Number(block));if(fn==='allocatedGauges')return [];if(fn==='staked')return {amount:1000n*E18};if(fn==='token0')return registry.aero.token;if(fn==='token1')return registry.legacy.USDC;if(fn==='getReserves')return [100n*E18,100000000n,0n];if(fn==='decimals')return address===registry.legacy.USDC?6:18;throw Error(fn);}}));
 const state=blankLedger('alignment'),point=await recordBoundary(state,contexts as any,origin+195,{id:'aligned:test'});expect(point?.timestamp).toBe(origin+195);expect(point?.pendingComplete).toBe(true);expect(at.every(block=>block===195)).toBe(true);expect(point?.tvlUsdcWad).toBe((1000n*E18).toString());
});
it('stores a one-provider read only as an explicitly observed boundary',async()=>{
 const origin=Date.parse(policy.positionCreatedAt)/1000,contexts=policy.chains.map(source=>({source:{...source,historyFromBlock:'0',seedGauges:[]},clients:source.key==='robinhood'?[{}]:[{},{}],block:200n,timestamp:origin+200,header:async(n:bigint)=>({timestamp:BigInt(origin)+n,hash:'0x'+'11'.repeat(32)}),read:async(address:string,signature:string)=>{const fn=signature.match(/^function (\w+)/)![1];if(fn==='allocatedGauges')return [];if(fn==='staked')return {amount:1000n};if(fn==='token0')return registry.aero.token;if(fn==='token1')return registry.legacy.USDC;if(fn==='getReserves')return [100n,100000000n,0n];if(fn==='decimals')return address===registry.legacy.USDC?6:18;throw Error(fn);}})),state=blankLedger('observed');
 expect(await recordBoundary(state,contexts as any,origin+100)).toBeUndefined();
 const point=await recordBoundary(state,contexts as any,origin+100,{id:'observed-boundary:'+String(origin+100),allowSingleProvider:true});
 expect(point?.pendingComplete).toBe(false);expect(point?.observedComplete).toBe(true);expect(point?.observationProviders?.[4663]).toBe(1);
 expect(await recordBoundary(state,contexts as any,origin+100,{id:point!.id})).toBeUndefined();
 const failed=blankLedger('retry');failed.snapshots.push({...point!,observedComplete:false});
 const recovered=await recordBoundary(failed,contexts as any,origin+100,{id:point!.id,allowSingleProvider:true});
 expect(recovered?.id).toContain(':retry:');expect(failed.snapshots).toHaveLength(2);expect(failed.snapshots[0].observedComplete).toBe(false);expect(failed.snapshots[1].observedComplete).toBe(true);
});

function cachedBoundary(){
 const now=Math.floor(Date.now()/1000),timestamp=now-1200,chainIds=policy.chains.map(c=>c.chainId),state=blankLedger('same-cutoff'),token='0x1111111111111111111111111111111111111111';
 const asset={chainId:8453,token,decimals:18,symbol:'TOKEN',amount:'1000000000000000000',valueUsdcWad:'2000000000000000000',price:{source:'price-feed' as const,observedAt:now-1750,reference:'old-feed',carriedForward:false}};
 const old={id:'aligned:cached',timestamp,recordedAt:now*1000-60000,backingAero:'1000',tvlUsdcWad:'1000',assets:[asset],prices:[structuredClone(asset)],pendingComplete:true,observedComplete:true,observationProviders:Object.fromEntries(chainIds.map(id=>[id,2])),chains:chainIds,errors:[]};state.snapshots.push(old);
 const contexts=policy.chains.map(source=>({source,clients:[{},{}],timestamp:now,header:()=>{throw Error('Should not reread archived chain quantities');},read:()=>{throw Error('Should not reread archived chain quantities');}}));return {state,old,contexts,now};
}
it('refreshes same-cutoff aligned prices by appending a whole observation without rereading or changing archived facts',async()=>{const {state,old,contexts,now}=cachedBoundary(),before=JSON.stringify(old),pricer=async(rows:typeof old.assets)=>{for(const a of rows){a.valueUsdcWad='3000000000000000000';a.price={source:'market-reference' as any,observedAt:now,reference:'fresh-market',carriedForward:false};}};const fresh=await recordBoundary(state,contexts as any,old.timestamp,{id:old.id,priceAssets:true,pricer:pricer as any});expect(fresh?.id).toContain(':retry:');expect(state.snapshots).toHaveLength(2);expect(JSON.stringify(old)).toBe(before);expect(fresh?.timestamp).toBe(old.timestamp);expect(fresh?.backingAero).toBe(old.backingAero);expect(fresh?.assets[0].amount).toBe(old.assets[0].amount);expect(fresh?.assets[0].price?.observedAt).toBe(now);expect(fresh?.prices?.[0].price?.observedAt).toBe(now);});
it.each(['failed','older','expired'])('keeps the original source age when same-cutoff repricing is %s',async mode=>{const {state,old,contexts,now}=cachedBoundary(),before=JSON.stringify(old),pricer=async(rows:typeof old.assets)=>{for(const a of rows){a.valueUsdcWad=mode==='failed'?null as any:'9000000000000000000';if(mode!=='failed')a.price={source:'price-feed',observedAt:now-(mode==='expired'?EARNED_YIELD_PRICE_MAX_AGE_SECONDS+1:1790),reference:'older-feed',carriedForward:false};}};const fresh=await recordBoundary(state,contexts as any,old.timestamp,{id:old.id,priceAssets:true,pricer:pricer as any});expect(fresh).toBe(old);expect(state.snapshots).toHaveLength(1);expect(JSON.stringify(old)).toBe(before);});
it('never gives an old unprovenanced ratio the new append timestamp',async()=>{const {state,old,contexts,now}=cachedBoundary();const unprovenanced={...old.prices[0],token:'0x2222222222222222222222222222222222222222',price:undefined};old.prices.push(unprovenanced as any);const before=JSON.stringify(old),pricer=async(rows:any[])=>{for(const a of rows)if(a.token===old.assets[0].token){a.valueUsdcWad='3000000000000000000';a.price={source:'market-reference',observedAt:now,reference:'fresh',carriedForward:false};}};const fresh=await recordBoundary(state,contexts as any,old.timestamp,{id:old.id,priceAssets:true,pricer});expect(fresh?.prices?.[1].valueUsdcWad).toBeNull();expect(fresh?.prices?.[1].price).toBeUndefined();expect(JSON.stringify(old)).toBe(before);});

it('includes incentive program29 and later pages instead of permanently truncating a manager at20',async()=>{
 const origin=Date.parse(policy.positionCreatedAt)/1000,manager='0x'+'11'.repeat(20),gauge='0x'+'22'.repeat(20),reward='0x'+'33'.repeat(20),ids:bigint[]=[];
 const contexts=policy.chains.map(source=>({source:{...source,historyFromBlock:'0',seedGauges:[]},clients:[{},{}],block:200n,timestamp:origin+200,factory:'0x'+'44'.repeat(20),header:async(n:bigint)=>({timestamp:BigInt(origin)+n,hash:'0x'+'55'.repeat(32)}),read:async(address:string,signature:string,args:bigint[])=>{
  const fn=signature.match(/^function (\w+)/)![1];
  if(fn==='allocatedGauges')return source.key==='base'?[gauge]:[];
  if(fn==='gaugeToRewards')return manager;if(fn==='rewardsToGauge')return gauge;
  if(fn==='staked')return{amount:1000n};if(fn==='token0')return registry.aero.token;if(fn==='token1')return registry.legacy.USDC;
  if(fn==='getReserves')return[100n,100000000n,0n];if(fn==='decimals')return address===registry.legacy.USDC?6:18;if(fn==='symbol')return'TOKEN';
  if(fn==='earnedFees')return[0n,0n];if(fn==='incentiveCount')return 29n;if(fn==='userRewardCheckpointIndex')return 0n;
  if(fn==='incentive')return{token:reward};if(fn==='earnedIncentives'){ids.push(args[1]);return args[1]===29n?123n:0n;}
  throw Error(fn);
 }})),state=blankLedger('program-pages');
 const point=await recordBoundary(state,contexts as any,origin+100);
 expect(ids).toEqual(Array.from({length:29},(_,i)=>BigInt(i+1)));expect(point?.observedComplete).toBe(true);
 expect(point?.assets.find(a=>a.token===reward)?.amount).toBe('123');
});
