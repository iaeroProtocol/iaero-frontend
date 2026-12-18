import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {Miniflare} from 'miniflare';
import {mkdtemp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPublicClient,custom,decodeFunctionData,encodeFunctionResult,keccak256,multicall3Abi,parseAbi,type Address} from 'viem';
import policy from '../config/protocol-yield.json';
import rawRegistry from '../config/base.registry.json';
import {alignYieldWindowEnd,historicalBoundary,pending,recordBoundary,YIELD_BOUNDARY_GRID_SECONDS} from '../server/yield-engine';
import {yieldContractReader} from '../server/yield-read-client';
import {createOnchainAeroPricer,type OnchainPriceContext,type OnchainPricingConfig} from '../server/yield-onchain-prices';
import {verifyNewStack} from '../server/new-stack';
import {indexLegacy,type LegacyIndex} from '../server/legacy-indexer';
import {inspectBootstrap} from '../server/bootstrap';
import {CODE_STABLE_FROM,createCodeCache} from '../src/live/read-http-fetch';
import {LEGACY_INDEX_REFRESH_MS,shouldRefreshLegacyIndex} from '../worker/index';
import {addClaim,addSnapshot,blankLedger,summariseYield,WEEK,type YieldAsset} from '../src/protocol-data/yield-model';
import {EARNED_YIELD_PRICE_MAX_AGE_SECONDS} from '../src/protocol-data/yield-freshness';
import {D1YieldStore,type YieldDB} from '../worker/d1-store';
import {marketWorth} from './helpers/iaero-market';
import type {BaseRegistry} from '../src/live/types';
import legacyConfig from '../config/legacy-history.json';

const E18=10n**18n;
const ZERO='0x0000000000000000000000000000000000000000';
const MULTICALL=policy.readBatch.address.toLowerCase();
const MULTICALL_CODE='0x60006000' as const;
const BATCH_POLICY={address:policy.readBatch.address,runtimeHash:keccak256(MULTICALL_CODE),batchSize:policy.readBatch.batchSize};
const addr=(n:number)=>('0x'+n.toString(16).padStart(40,'0')) as Address;
const hash=(n:number)=>('0x'+n.toString(16).padStart(64,'0')) as `0x${string}`;
const baseSource=policy.chains.find(c=>c.chainId===8453)!;
const registry=rawRegistry as unknown as BaseRegistry;

describe('Phase 1 RPC efficiency: pending() Multicall3 batching & gauge error isolation',()=>{
 const pendingAbi=parseAbi([
  'function allocatedGauges(uint256) view returns(address[])',
  'function gaugeToRewards(address) view returns(address)',
  'function rewardsToGauge(address) view returns(address)',
  'function token0() view returns(address)',
  'function token1() view returns(address)',
  'function earnedFees(uint256,uint256) view returns(uint256,uint256)',
  'function incentiveCount() view returns(uint256)',
  'function userRewardCheckpointIndex(uint256) view returns(uint256)',
  'function incentive(uint256) view returns((address token,uint256 amount,uint256 rate,uint48 start,uint48 end,address creator))',
  'function earnedIncentives(uint256,uint256,uint256) view returns(uint256)',
  'function decimals() view returns(uint8)',
  'function symbol() view returns(string)',
 ]);

 it('batches 71 Base gauges, 142 incentive programs and 16 tokens into <= 16 eth_calls with zero duplicate gaugeToRewards reads',async()=>{
  const gaugeCount=71,programsPerGauge=2;
  const factory=addr(0xf001);
  const gauges=Array.from({length:gaugeCount},(_,i)=>addr(0x1000+i));
  const vrms=Array.from({length:gaugeCount},(_,i)=>addr(0x2000+i));
  const gaugeToVrm=new Map(gauges.map((g,i)=>[g.toLowerCase(),vrms[i]]));
  const vrmToGauge=new Map(vrms.map((v,i)=>[v.toLowerCase(),gauges[i]]));
  const tokens=Array.from({length:16},(_,i)=>i===0?(baseSource.usdc!.toLowerCase() as Address):addr(0x3000+i));
  const vrmIndex=new Map(vrms.map((v,i)=>[v.toLowerCase(),i]));

  let rawEthCalls=0,rawGetCodes=0,innerGaugeToRewards=0,innerRewardsToGauge=0;
  const execInner=(to:string,data:`0x${string}`)=>{
   const {functionName,args}=decodeFunctionData({abi:pendingAbi,data});
   const target=to.toLowerCase();
   const out=(result:unknown)=>encodeFunctionResult({abi:pendingAbi,functionName,result} as any);
   if(functionName==='allocatedGauges')return out(gauges);
   if(functionName==='gaugeToRewards'){innerGaugeToRewards++;return out(gaugeToVrm.get(String(args![0]).toLowerCase())??ZERO);}
   if(functionName==='rewardsToGauge'){innerRewardsToGauge++;return out(vrmToGauge.get(String(args![0]).toLowerCase())??ZERO);}
   const idx=vrmIndex.get(target);
   if(idx!==undefined){
    const t0=tokens[idx%tokens.length],t1=tokens[(idx+1)%tokens.length];
    if(functionName==='token0')return out(t0);
    if(functionName==='token1')return out(t1);
    if(functionName==='earnedFees')return out([1000n,2000n]);
    if(functionName==='incentiveCount')return out(BigInt(programsPerGauge));
    if(functionName==='userRewardCheckpointIndex')return out(5n);
    if(functionName==='incentive'){const pid=Number(args![0]);return out({token:tokens[(idx+pid)%tokens.length],amount:0n,rate:0n,start:0,end:0,creator:ZERO});}
    if(functionName==='earnedIncentives')return out(500n);
   }
   if(functionName==='decimals')return out(target===baseSource.usdc!.toLowerCase()?6:18);
   if(functionName==='symbol')return out(target===baseSource.usdc!.toLowerCase()?'USDC':'TKN');
   throw Error('unexpected '+functionName+' on '+target);
  };

  const client=createPublicClient({
   transport:custom({request:async({method,params}:any)=>{
    if(method==='eth_getCode'){rawGetCodes++;return MULTICALL_CODE;}
    if(method==='eth_call'){
     rawEthCalls++;
     const [{to,data}]=params;
     if(String(to).toLowerCase()===MULTICALL){
      const decoded=decodeFunctionData({abi:multicall3Abi,data});
      if(decoded.functionName!=='aggregate3')throw Error('unexpected_multicall');
      return encodeFunctionResult({
       abi:multicall3Abi,functionName:'aggregate3',
       result:decoded.args[0].map(c=>{try{return {success:true,returnData:execInner(c.target,c.callData)};}catch{return {success:false,returnData:'0x' as const};}}),
      });
     }
     return execInner(to,data);
    }
    throw Error('unexpected method '+method);
   }},{retryCount:0}),
   ccipRead:false,
  });

  const readContract=yieldContractReader([client],8453,BATCH_POLICY);
  const block=60_000_000n;
  const ctx={
   source:{...baseSource,seedGauges:[]},
   clients:[client],
   block,timestamp:1795678000,hash:hash(1),factory,
   read:(a:string,s:string,args:readonly unknown[]=[],at=block)=>readContract({address:a as Address,abi:parseAbi([s]),functionName:s.match(/^function (\w+)/)![1],args,blockNumber:at}),
   header:async()=>({hash:hash(1),timestamp:1795678000n}),
  };

  const res=await pending(ctx as any,blankLedger('base-71'),block);
  expect(res.errors).toEqual([]);
  expect(res.assets).toHaveLength(16);
  // Sum across 71 gauges: 71*(1000+2000) fees + 71*2*500 incentives = 284,000 raw units total
  const totalRaw=res.assets.reduce((acc,a)=>acc+BigInt(a.amount),0n);
  expect(totalRaw).toBe(BigInt(gaugeCount)*(1000n+2000n+BigInt(programsPerGauge)*500n));
  // Canonical USDC exact valuation preserved
  const usdcAsset=res.assets.find(a=>a.token.toLowerCase()===baseSource.usdc!.toLowerCase())!;
  expect(usdcAsset.decimals).toBe(6);
  expect(usdcAsset.valueUsdcWad).toBe((BigInt(usdcAsset.amount)*10n**12n).toString());
  // Efficiency assertions:
  // 1) Zero duplicate gaugeToRewards reads (71 total, NOT 142!)
  expect(innerGaugeToRewards).toBe(gaugeCount);
  expect(innerRewardsToGauge).toBe(gaugeCount);
  // 2) Single eth_getCode proof for the block
  expect(rawGetCodes).toBe(1);
  // 3) <= 16 total raw eth_calls (down from ~435 sequential calls = >96% reduction!)
  expect(rawEthCalls).toBeLessThanOrEqual(16);
 });

 it('isolates failing, spoofed and reverting gauges without losing healthy sibling gauges',async()=>{
  const factory=addr(0xf002);
  const goodGauge=addr(0x11),goodVrm=addr(0x21);
  const revertLookupGauge=addr(0x12);
  const spoofGauge=addr(0x13),spoofVrm=addr(0x23);
  const revertFeesGauge=addr(0x14),revertFeesVrm=addr(0x24);
  const revertProgGauge=addr(0x15),revertProgVrm=addr(0x25);
  const tokenA=addr(0x31),tokenB=addr(0x32);

  const ctx={
   source:{...baseSource,seedGauges:[]},
   clients:[{}],
   block:100n,timestamp:1795678000,hash:hash(2),factory,
   header:async()=>({hash:hash(2),timestamp:1795678000n}),
   read:async(a:string,sig:string,args:readonly unknown[]=[])=>{
    const fn=sig.match(/^function (\w+)/)![1],target=a.toLowerCase();
    if(fn==='allocatedGauges')return [goodGauge,revertLookupGauge,spoofGauge,revertFeesGauge,revertProgGauge];
    if(fn==='gaugeToRewards'){
     const g=String(args[0]).toLowerCase();
     if(g===revertLookupGauge)throw Error('rpc_revert');
     if(g===goodGauge)return goodVrm;
     if(g===spoofGauge)return spoofVrm;
     if(g===revertFeesGauge)return revertFeesVrm;
     if(g===revertProgGauge)return revertProgVrm;
     return ZERO;
    }
    if(fn==='rewardsToGauge'){
     const v=String(args[0]).toLowerCase();
     if(v===goodVrm)return goodGauge;
     if(v===spoofVrm)return goodGauge; // Mismatched back-pointer -> must reject!
     if(v===revertFeesVrm)return revertFeesGauge;
     if(v===revertProgVrm)return revertProgGauge;
     return ZERO;
    }
    if(target===revertFeesVrm&&fn==='earnedFees')throw Error('fees_revert');
    if(fn==='token0')return tokenA;
    if(fn==='token1')return tokenB;
    if(fn==='earnedFees')return [target===goodVrm?100n:200n,0n];
    if(fn==='incentiveCount')return target===revertProgVrm?1n:1n;
    if(fn==='userRewardCheckpointIndex')return 1n;
    if(fn==='incentive')return {token:tokenB};
    if(fn==='earnedIncentives'){if(target===revertProgVrm)throw Error('prog_revert');return 50n;}
    if(fn==='decimals')return 18;
    if(fn==='symbol')return 'TOK';
    throw Error('unexpected '+fn);
   },
  };

  const res=await pending(ctx as any,blankLedger('iso'),100n);
  expect(res.errors).toEqual(['A gauge reward read could not be verified.']);
  // Healthy gauge (100 tokenA + 50 tokenB) and revertProgGauge's fee leg (200 tokenA) were collected
  expect(res.assets.find(a=>a.token===tokenA)?.amount).toBe('300');
  expect(res.assets.find(a=>a.token===tokenB)?.amount).toBe('50');
 });
});

describe('Phase 1 RPC efficiency: historicalBoundary() secant/bracket exactness',()=>{
 // Exact Base-like 10.1M-block chain with a 10x regime shift at block 604,800:
 // blocks [0 .. 604_800]: 2.0 s/block (14 days = 1,209,600 s)
 // blocks [604_801 .. 10_100_000]: 0.2 s/block (5 blocks share each integer second!)
 const ORIGIN_TS=1792631969;
 const SHIFT_BLOCK=604_800n;
 const HEAD_BLOCK=10_100_000n;
 const SHIFT_TS=ORIGIN_TS+Number(SHIFT_BLOCK)*2;
 const blockTs=(b:bigint)=>b<=SHIFT_BLOCK?ORIGIN_TS+Number(b)*2:SHIFT_TS+Math.floor(Number(b-SHIFT_BLOCK)/5);
 const HEAD_TS=blockTs(HEAD_BLOCK);

 async function naiveBinarySearch(tsOf:(b:bigint)=>number,lo:bigint,hi:bigint,target:number){
  let calls=1;
  if(tsOf(lo)>target)throw Error('yield_boundary_precedes_chain_history');
  while(lo<hi){
   const mid=(lo+hi+1n)/2n;
   calls++;
   if(tsOf(mid)<=target)lo=mid;else hi=mid-1n;
  }
  return {block:lo,calls};
 }

 it('matches naive binary search to the exact block across a 10.1M-block 10x regime shift in <= 7 average calls (vs 24)',async()=>{
  const targets=[
   HEAD_TS,            // Fast path: 0 calls when originTs passed
   HEAD_TS-600,        // 10 min ago (0.2s regime)
   HEAD_TS-604800,     // 7 days ago (0.2s regime)
   SHIFT_TS+3600,      // 1 hour after regime shift
   SHIFT_TS,           // Exact regime shift boundary (5 blocks share SHIFT_TS)
   SHIFT_TS-1,         // 1 second before regime shift (odd second between 2s blocks)
   ORIGIN_TS+50000,    // Early 2s regime
   ORIGIN_TS,          // Exact origin block
  ];

  let totalSecantCalls=0,totalNaiveCalls=0;
  for(const target of targets){
   let calls=0;
   const ctx={
    source:{...baseSource,historyFromBlock:'0'},
    block:HEAD_BLOCK,
    timestamp:HEAD_TS,
    header:async(n:bigint)=>{calls++;return {timestamp:BigInt(blockTs(n)),hash:hash(Number(n%1000n))};},
   };
   const got=await historicalBoundary(ctx as any,target,ORIGIN_TS);
   const ref=await naiveBinarySearch(blockTs,0n,HEAD_BLOCK,target);
   expect(got).toBe(ref.block);
   expect(blockTs(got)).toBeLessThanOrEqual(target);
   if(got<HEAD_BLOCK)expect(blockTs(got+1n)).toBeGreaterThan(target);
   if(target===HEAD_TS)expect(calls).toBe(0);
   totalSecantCalls+=calls;
   totalNaiveCalls+=ref.calls;
  }
  expect(totalSecantCalls/targets.length).toBeLessThanOrEqual(7);
  expect(totalNaiveCalls/targets.length).toBeGreaterThan(20);

  // Preceding chain history still throws identically
  let errCalls=0;
  const ctx={source:{...baseSource,historyFromBlock:'0'},block:HEAD_BLOCK,timestamp:HEAD_TS,header:async(n:bigint)=>{errCalls++;return {timestamp:BigInt(blockTs(n)),hash:hash(1)};}};
  await expect(historicalBoundary(ctx as any,ORIGIN_TS-1)).rejects.toThrow('yield_boundary_precedes_chain_history');
  expect(errCalls).toBe(1);
 });

 it('stays exact and O(log N) bounded on an adversarial 50,000-block flat timestamp plateau',async()=>{
  const head=1_000_000n;
  // Blocks 400_000..450_000 all have the exact same timestamp!
  const advTs=(b:bigint)=>{
   if(b<400_000n)return 1000+Number(b);
   if(b<=450_000n)return 401_000;
   return 401_000+Number(b-450_000n)*10;
  };
  let calls=0;
  const ctx={
   source:{...baseSource,historyFromBlock:'0'},
   block:head,
   timestamp:advTs(head),
   header:async(n:bigint)=>{calls++;return {timestamp:BigInt(advTs(n)),hash:hash(1)};},
  };
  const got=await historicalBoundary(ctx as any,401_000,1000);
  expect(got).toBe(450_000n); // Must return the LAST block in the plateau
  expect(calls).toBeLessThanOrEqual(45);
 });
});

describe('Phase 1 RPC efficiency: quantized 15-min boundaries & D1 cache reuse',()=>{
 it('snaps to the 15-min grid safely, preserves short synthetic windows and fails open to rawWindowEnd on finality lag',()=>{
  const origin=Date.parse(policy.positionCreatedAt)/1000;
  const now=origin+10*86400+732; // 12m12s past an hour
  // Normal production: finalized head 10 min behind wall clock -> snaps to 15-min boundary
  const raw=now-600;
  const snapped=alignYieldWindowEnd(raw,origin,YIELD_BOUNDARY_GRID_SECONDS,now);
  expect(snapped%YIELD_BOUNDARY_GRID_SECONDS).toBe(0);
  expect(snapped).toBeLessThanOrEqual(raw);
  expect(raw-snapped).toBeLessThan(YIELD_BOUNDARY_GRID_SECONDS);
  // Exact weekly grid alignment: 7 days = 672 * 900s -> windowStart lands on same grid!
  expect(WEEK%YIELD_BOUNDARY_GRID_SECONDS).toBe(0);
  expect((snapped-WEEK)%YIELD_BOUNDARY_GRID_SECONDS).toBe(0);

  // Short synthetic test chain (< 900s span, e.g. yield-ink.test.ts): never snaps
  expect(alignYieldWindowEnd(now-60,now-160,YIELD_BOUNDARY_GRID_SECONDS,now)).toBe(now-60);

  // Finality lag freshness fail-safe: if snapping would leave <30 min before 2h expiry, do NOT snap
  const laggedRaw=now-(EARNED_YIELD_PRICE_MAX_AGE_SECONDS-1700);
  expect(alignYieldWindowEnd(laggedRaw,origin,YIELD_BOUNDARY_GRID_SECONDS,now)).toBe(laggedRaw);
 });

 describe('real Miniflare D1 quantized boundary persistence & zero-RPC reuse',()=>{
  let mf:Miniflare,db:YieldDB,folder:string;
  beforeAll(async()=>{
   folder=await mkdtemp(join(tmpdir(),'iaero-rpc-eff-d1-'));
   mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',compatibilityDate:'2026-07-30',d1Databases:{YIELD_DB:'rpc-eff'},d1Persist:folder});
   db=await mf.getD1Database('YIELD_DB') as unknown as YieldDB;
   const sql=(await Promise.all(['0001_yield.sql','0002_claim_assessments.sql'].map(f=>readFile('worker/migrations/'+f,'utf8')))).join('\n');
   for(const s of sql.split(/;\s*\n/).filter(x=>x.trim()))await db.exec(s+';');
  },30000);
  afterAll(async()=>{await mf?.dispose();});

  it('reuses 7-day-old observed-aligned snapshot as windowStart and Tick-1 snapshot on Tick-2 with ZERO chain RPCs, while invalidating on 1->2 provider upgrade',async()=>{
   const chainIds=policy.chains.map(c=>c.chainId);
   const providers1=Object.fromEntries(chainIds.map(id=>[id,1]));
   const windowEnd=Math.floor((Date.parse(policy.positionCreatedAt)/1000+14*86400)/900)*900;
   const windowStart=windowEnd-WEEK;
   const nowMs=(windowEnd+300)*1000;
   const tok=addr(0x7777);
   const pos='rpc-eff-reuse';

   const writer=new D1YieldStore(db,pos,'writer',()=>nowMs);
   writer.prepare(windowStart,chainIds,windowEnd);
   await writer.acquire();
   await writer.update(async s=>{
    for(const id of chainIds)s.cursors[id]={block:'500',hash:hash(500),timestamp:windowEnd+300,fromBlock:'1',providers:1,complete:true,gauges:[]};
    // 7-day-old END observation (id = observed-aligned:${windowStart})
    addSnapshot(s,{
     id:'observed-aligned:'+windowStart,
     timestamp:windowStart,
     recordedAt:windowStart*1000+5000,
     backingAero:(1000n*E18).toString(),
     tvlUsdcWad:(1000n*E18).toString(),
     assets:[{chainId:8453,token:tok,amount:(5n*E18).toString(),decimals:18,symbol:'RWD',valueUsdcWad:(5n*E18).toString()}],
     prices:[{chainId:8453,token:tok,amount:E18.toString(),decimals:18,symbol:'RWD',valueUsdcWad:E18.toString()}],
     pendingComplete:false,observedComplete:true,observationProviders:providers1,chains:chainIds,errors:[],
     iaeroMarket:marketWorth(1000n*E18,windowStart),
    });
    // Intermediate snapshot 3 days ago -> must stay projected (assets: [])
    addSnapshot(s,{
     id:'observed-aligned:'+(windowEnd-3*86400),
     timestamp:windowEnd-3*86400,
     recordedAt:(windowEnd-3*86400)*1000,
     backingAero:(1000n*E18).toString(),
     tvlUsdcWad:(1000n*E18).toString(),
     assets:[{chainId:8453,token:tok,amount:(6n*E18).toString(),decimals:18,symbol:'RWD',valueUsdcWad:(6n*E18).toString()}],
     pendingComplete:false,observedComplete:true,observationProviders:providers1,chains:chainIds,errors:[],
    });
    // Tick 1 END observation at windowEnd, intentionally containing 1 unpriced token to verify Tick 2 reprices without re-reading chain!
    addSnapshot(s,{
     id:'observed-aligned:'+windowEnd,
     timestamp:windowEnd,
     recordedAt:windowEnd*1000+10_000,
     backingAero:(1000n*E18).toString(),
     tvlUsdcWad:(1000n*E18).toString(),
     assets:[{chainId:8453,token:tok,amount:(15n*E18).toString(),decimals:18,symbol:'RWD',valueUsdcWad:null}],
     prices:[{chainId:8453,token:tok,amount:E18.toString(),decimals:18,symbol:'RWD',valueUsdcWad:null}],
     pendingComplete:false,observedComplete:true,observationProviders:providers1,chains:chainIds,errors:[],
     iaeroMarket:marketWorth(1000n*E18,windowEnd),
    });
    // Extra newer pre-deploy timestamp row to prove alignedEnd is still loaded in full even when not max(timestamp)!
    addSnapshot(s,{
     id:'observed-aligned:'+(windowEnd+123),
     timestamp:windowEnd+123,
     recordedAt:windowEnd*1000+123_000,
     backingAero:(1000n*E18).toString(),
     tvlUsdcWad:(1000n*E18).toString(),
     assets:[],pendingComplete:false,observedComplete:true,observationProviders:providers1,chains:chainIds,errors:[],
    });
    addClaim(s,{id:'c-mid',chainId:8453,block:'400',blockHash:hash(400),timestamp:windowEnd-3600,transactionHash:hash(400),logIndex:0,manager:tok,recipient:tok,recipientRecognised:true,token:tok,amount:(2n*E18).toString(),decimals:18,symbol:'RWD',kind:'fees',programId:null,valueUsdcWad:null,valuation:'unpriced',providers:1});
   });
   await writer.release();

   // Reopen on Tick 2 with prepare(windowStart, chainIds, windowEnd)
   const reader=new D1YieldStore(db,pos,'reader',()=>nowMs);
   reader.prepare(windowStart,chainIds,windowEnd);
   const loaded=await reader.load();
   // Both windowStart (7d old!) and windowEnd are loaded in full; intermediate is projected!
   expect(loaded.snapshots.find(s=>s.id==='observed-aligned:'+windowStart)?.assets).toHaveLength(1);
   expect(loaded.snapshots.find(s=>s.id==='observed-aligned:'+windowEnd)?.assets).toHaveLength(1);
   expect(loaded.snapshots.find(s=>s.id==='observed-aligned:'+(windowEnd-3*86400))?.assets).toHaveLength(0);

   // Contexts that THROW if ANY chain RPC is invoked!
   const zeroRpcContexts=policy.chains.map(source=>({
    source,clients:[{}],block:500n,timestamp:windowEnd+300,
    header:()=>{throw Error('unexpected chain header RPC');},
    read:()=>{throw Error('unexpected chain contract RPC');},
   }));

   // 1) windowStart reuses 7-day-old observed-aligned snapshot in 0 RPCs!
   const reusedStart=await recordBoundary(loaded,zeroRpcContexts as any,windowStart,{id:'observed-boundary:'+windowStart,allowSingleProvider:true});
   expect(reusedStart?.id).toBe('observed-aligned:'+windowStart);
   expect(reusedStart?.assets[0].amount).toBe((5n*E18).toString());

   // 2) Tick-2 windowEnd reuses Tick-1 quantities in 0 chain RPCs AND heals the unpriced token via pricer!
   const pricer=async(rows:YieldAsset[])=>{
    for(const a of rows){
     a.valueUsdcWad=(BigInt(a.amount)*2n).toString(); // $2/RWD
     a.price={source:'market-reference',observedAt:Math.floor(Date.now()/1000)-5,reference:'aero:base:'+tok,carriedForward:false};
    }
   };
   const reusedEnd=await recordBoundary(loaded,zeroRpcContexts as any,windowEnd,{id:'observed-aligned:'+windowEnd,priceAssets:true,allowSingleProvider:true,pricer});
   expect(reusedEnd?.id).toContain('observed-aligned:'+windowEnd+':retry:');
   expect(reusedEnd?.assets[0].valueUsdcWad).toBe((30n*E18).toString());

   // 3) summariseYield computes exact 7-day earned income: (15 - 5 + 2) * $2 = $24!
   const summary=summariseYield(loaded,windowEnd,chainIds,policy.economicAssetAliases,{startedAt:windowStart});
   expect(summary.annualised.windowSeconds).toBe(WEEK);
   expect(summary.annualised.earnedIncomeUsdcWad).toBe((24n*E18).toString());
   expect(summary.annualised.stakersNetApy).toBeGreaterThan(0);

   // 4) Upgrading to 2 independent providers MUST invalidate the 1-provider 7-day cache!
   let upgradeReads=0;
   const upgradedContexts=policy.chains.map(source=>({
    source:{...source,historyFromBlock:'0',seedGauges:[]},
    clients:[{},{}],block:500n,timestamp:windowEnd+300,factory:addr(0x99),
    header:async(n:bigint)=>({timestamp:BigInt(windowStart)-10n+n,hash:hash(Number(n))}),
    read:async(a:string,sig:string)=>{
     upgradeReads++;
     const fn=sig.match(/^function (\w+)/)![1];
     if(fn==='allocatedGauges')return [];
     if(fn==='staked')return {amount:1000n*E18};
     if(fn==='token0')return registry.aero.token;
     if(fn==='token1')return registry.legacy.USDC;
     if(fn==='getReserves')return [100n*E18,100_000_000n,0n];
     if(fn==='decimals')return a.toLowerCase()===registry.legacy.USDC.toLowerCase()?6:18;
     throw Error(fn);
    },
   }));
   const upgraded=await recordBoundary(loaded,upgradedContexts as any,windowStart,{id:'boundary:'+windowStart});
   expect(upgradeReads).toBeGreaterThan(0);
   expect(upgraded?.id).toBe('boundary:'+windowStart);
   expect(upgraded?.pendingComplete).toBe(true);
  });
 });
});

describe('Phase 1 RPC efficiency: verifyNewStack, onchain pricer & legacy-indexer batching',()=>{
 it('verifyNewStack fires all 11 mandatory link checks concurrently in one batch while preserving fail-closed rejection',async()=>{
  const runtime='0x60006000' as const,rtHash=keccak256(runtime);
  const keys=['svault','streamingDistributor','rewardForwarder','revenueConverter','emissionsModule','streamAutoVault','stakedCollateral'];
  const addresses=Object.fromEntries(keys.map((k,i)=>[k,addr(i+1)]));
  const manifest={version:1,chainId:8453,enabled:true,acceptedReview:'sha256:'+'cd'.repeat(32),addresses,runtimeHashes:Object.fromEntries(keys.map(k=>[k,rtHash]))};
  const map:Record<string,Record<string,string>>={
   svault:{AERO:registry.aero.token,iAERO:registry.legacy.iAERO,escrow:registry.aero.votingEscrow,voter:registry.aero.voter,emissionsModule:addresses.emissionsModule},
   streamingDistributor:{stakingToken:registry.legacy.iAERO,rewardToken:registry.legacy.USDC},
   emissionsModule:{LIQ:registry.legacy.LIQ,vault:addresses.svault},
   revenueConverter:{distributor:addresses.streamingDistributor,USDC:registry.legacy.USDC},
   streamAutoVault:{iAERO:registry.legacy.iAERO,USDC:registry.legacy.USDC,distributor:addresses.streamingDistributor},
   stakedCollateral:{stream:addresses.streamingDistributor,receipt:addresses.streamingDistributor,USDC:registry.legacy.USDC},
  };
  let activeReads=0,maxConcurrentReads=0,activeCodes=0,maxConcurrentCodes=0;
  const res=await verifyNewStack(
   manifest,registry,
   async(a,sig)=>{
    activeReads++;maxConcurrentReads=Math.max(maxConcurrentReads,activeReads);
    await Promise.resolve();
    const key=keys.find(k=>addresses[k]===a)!,fn=sig.match(/^function (\w+)/)![1];
    activeReads--;
    return map[key][fn];
   },
   async()=>{
    activeCodes++;maxConcurrentCodes=Math.max(maxConcurrentCodes,activeCodes);
    await Promise.resolve();
    activeCodes--;
    return runtime;
   },
  );
  expect(res.ready).toBe(true);
  expect(maxConcurrentCodes).toBe(5); // All 5 required bytecodes verified concurrently
  expect(maxConcurrentReads).toBe(11); // All 11 mandatory link checks batched in 1 wave!

  // Fail-closed still rejects a bad link
  const bad=await verifyNewStack(manifest,registry,async(a,sig)=>sig.includes('USDC')?ZERO:map[keys.find(k=>addresses[k]===a)!][sig.match(/^function (\w+)/)![1]],async()=>runtime);
  expect(bad.ready).toBe(false);
 });

 it('on-chain Aero pricer fuses decimals, verification and pool state into 2 Multicall3 waves per lookup',async()=>{
  const BASE_USDC=baseSource.usdc!.toLowerCase(),BASE_WETH=policy.onchainPricing.hubs['8453'].weth.toLowerCase();
  const CL_FACTORY=addr(0xc1),POOL=addr(0xa1),REG=addr(0xf1);
  const nowSec=1795678000,Q96=2n**96n;
  const sqrtPrice=BigInt(Math.round(Math.sqrt(2000*1e6/1e18)*Number(Q96)));
  const poolAbi=parseAbi([
   'function targetFactories() view returns(address[])',
   'function targetToFactory(address) view returns(address)',
   'function tickSpacings() view returns(int24[])',
   'function isPool(address) view returns(bool)',
   'function getPool(address,address,int24) view returns(address)',
   'function factory() view returns(address)',
   'function token0() view returns(address)',
   'function token1() view returns(address)',
   'function balanceOf(address) view returns(uint256)',
   'function slot0() view returns(uint160,int24,uint16,uint16,uint16,bool)',
   'function liquidity() view returns(uint128)',
   'function decimals() view returns(uint8)',
  ]);
  const waves:string[][]=[];
  const exec=(to:string,data:`0x${string}`)=>{
   const {functionName}=decodeFunctionData({abi:poolAbi,data}),t=to.toLowerCase();
   const out=(r:unknown)=>encodeFunctionResult({abi:poolAbi,functionName,result:r} as any);
   if(functionName==='targetFactories')return out([CL_FACTORY]);
   if(functionName==='tickSpacings')return out([100]);
   if(functionName==='getPool')return out(POOL);
   if(functionName==='factory')return out(CL_FACTORY);
   if(functionName==='targetToFactory')return out(CL_FACTORY);
   if(functionName==='isPool')return out(true);
   if(functionName==='token0')return out(BASE_WETH);
   if(functionName==='token1')return out(BASE_USDC);
   if(functionName==='balanceOf')return out(1_000_000n*10n**6n);
   if(functionName==='slot0')return out([sqrtPrice,0,0,0,0,true]);
   if(functionName==='liquidity')return out(10n**20n);
   if(functionName==='decimals')return out(t===BASE_USDC?6:18);
   throw Error('unexpected '+functionName);
  };
  const client=createPublicClient({
   transport:custom({request:async({method,params}:any)=>{
    if(method==='eth_getCode')return MULTICALL_CODE;
    if(method==='eth_call'){
     const [{to,data}]=params;
     if(String(to).toLowerCase()===MULTICALL){
      const decoded=decodeFunctionData({abi:multicall3Abi,data});
      if(decoded.functionName!=='aggregate3')throw Error('unexpected_multicall');
      const fns=decoded.args[0].map(c=>decodeFunctionData({abi:poolAbi,data:c.callData}).functionName);
      waves.push(fns);
      return encodeFunctionResult({abi:multicall3Abi,functionName:'aggregate3',result:decoded.args[0].map(c=>({success:true,returnData:exec(c.target,c.callData)}))});
     }
     waves.push([decodeFunctionData({abi:poolAbi,data}).functionName]);
     return exec(to,data);
    }
    throw Error('unexpected '+method);
   }},{retryCount:0}),
   ccipRead:false,
  });
  const readContract=yieldContractReader([client],8453,BATCH_POLICY);
  const ctx:OnchainPriceContext={
   source:{key:'base',chainId:8453,usdc:BASE_USDC},
   clients:[{getBlock:async()=>({number:1000n,timestamp:BigInt(nowSec-2)})}],
   block:950n,timestamp:nowSec-60,factory:REG,
   read:(a,s,args=[],at=1000n)=>readContract({address:a as Address,abi:parseAbi([s]),functionName:s.match(/^function (\w+)/)![1],args,blockNumber:at}),
  };
  const cfg:OnchainPricingConfig={minDepthUsdc:5000,minHubDepthUsdc:25000,maxSpreadBps:500,hubs:{'8453':{weth:BASE_WETH,extra:[]}}};
  const pricer=createOnchainAeroPricer([ctx],cfg,{maxAgeSeconds:2100,maxFutureSeconds:60,now:()=>nowSec*1000});
  const weth:YieldAsset={chainId:8453,token:BASE_WETH,amount:E18.toString(),decimals:18,symbol:'WETH',valueUsdcWad:null};
  await pricer([weth]);
  expect(Number(BigInt(weth.valueUsdcWad!))/1e18).toBeCloseTo(2000,0);
  // Session setup (targetFactories + tickSpacings = 2 waves) + WETH lookup (getPool + 1 fused wave = 2 waves) = 4 total eth_calls!
  expect(waves).toHaveLength(4);
  // The fused wave combines decimals, factory/isPool/token0/token1/balanceOf, AND slot0/liquidity in ONE Multicall3!
  expect(waves[3]).toEqual(expect.arrayContaining(['decimals','factory','targetToFactory','isPool','token0','token1','balanceOf','slot0','liquidity']));
 });

 it('legacy-indexer deduplicates unanimous head and final cursor block headers without weakening disagreement checks',async()=>{
  const head=54_000_000n,h=hash(54);
  const now=BigInt(Math.floor(Date.now()/1000));
  const prior:LegacyIndex={
   version:1,chainId:8453,head:(head-100n).toString(),readAtMs:Date.now()-60_000,complete:true,providers:2,errors:[],
   targets:Object.fromEntries(legacyConfig.targets.map(t=>[t.key,{block:(head-100n).toString(),hash:hash(53),pairs:[],epochs:[],span:10000}])),
  };
  let blockCalls=0;
  const makeClients=(disagreeHead=false)=>[0,1].map(i=>({
   getChainId:async()=>8453,
   getBlock:async(r:any)=>{
    blockCalls++;
    const headHash=disagreeHead&&i===1?hash(99):h;
    if(r.blockTag==='finalized')return {number:head,hash:headHash,timestamp:now};
    return {number:r.blockNumber,hash:r.blockNumber===head-100n?hash(53):headHash,timestamp:now};
   },
   getCode:async()=>'0x' as const,
   request:async()=>[],
  }));

  const out=await indexLegacy(['https://a.test','https://b.test'],prior,120,{clients:makeClients(false)});
  expect(out.complete).toBe(true);
  // 2 finalized heads + 2*2 prior checkpoint verifications = 6 calls (0 redundant head re-reads at start or end!)
  expect(blockCalls).toBe(6);

  // Disagreement at finalized head still forces header(head) and rejects cleanly!
  await expect(indexLegacy(['https://a.test','https://b.test'],prior,120,{clients:makeClients(true)})).rejects.toThrow('legacy_header_disagreement');
 });

 it('inspectBootstrap reuses post-EIP-6780 codeCache across rebuilds and deduplicates unanimous head without hiding provider disagreement',async()=>{
  const timestamp=BigInt(Math.floor(Date.now()/1000));
  let blockNum=CODE_STABLE_FROM+10_000n;
  let codeCalls=0,blockCalls=0;
  const makeClient=(badCode=false)=>({
   getChainId:async()=>8453,
   getBlock:async()=>{blockCalls++;return {number:blockNum,timestamp,hash:hash(Number(blockNum%1000n))};},
   getCode:async()=>{codeCalls++;return badCode?'0x6001':'0x6000';},
   readContract:async({address,functionName:fn}:any)=>{
    if(fn==='iAERO')return registry.legacy.iAERO;
    if(fn==='receiptToken')return registry.legacy.stiAERO;
    if(fn==='USDC')return registry.legacy.USDC;
    if(fn==='epochDist')return registry.legacy.epochDistributor;
    if(fn==='paused')return false;
    if(fn==='staked')return {amount:1000n*E18,isPermanent:true};
    if(fn==='totalStaked')return 100n;
    if(fn==='ownerOf'||fn==='treasury')return addr(0x11);
    if(fn==='allTokens'||fn==='allocationChainIds')return [];
    if(fn==='allocationChainAmounts')return 1000n;
    if(fn==='weth')return registry.legacy.WETH;
    if(fn==='allowedOutToken')return true;
    if(fn==='token0')return address.toLowerCase()===registry.sweep.aeroIaeroPool.toLowerCase()?registry.legacy.iAERO:address.toLowerCase()===registry.marketData.liqUsdcPool.toLowerCase()?registry.legacy.LIQ:registry.aero.token;
    if(fn==='token1'&&address.toLowerCase()===registry.sweep.aeroIaeroClPool.toLowerCase())return registry.legacy.iAERO;
    if(fn==='token1')return address.toLowerCase()===registry.sweep.aeroIaeroPool.toLowerCase()?registry.aero.token:registry.legacy.USDC;
    if(fn==='POOL_TYPE')return '0x56325f564f4c4154494c45000000000000000000000000000000000000000000';
    if(fn==='getReserves')return [1000n*E18,1_000_000_000n,0n];
    if(fn==='decimals')return address.toLowerCase()===registry.legacy.USDC.toLowerCase()?6:18;
    if(fn==='totalSupply')return 10000n*E18;
    if(fn==='LIQ')return registry.legacy.LIQ;
    if(fn==='LOCK_PERIOD')return 604800n;
    if(fn==='balanceOf')return 0n;
    if(fn==='streams')return [addr(0x11),100n,0n,1n,2_000_000_000n];
    if(fn==='vested')return 0n;
    throw Error(fn);
   },
  });
  const cache=createCodeCache();
  const c=[makeClient(false),makeClient(false)];
  // 1st rebuild populates EIP-6780 codeCache after both providers agree; unanimous head uses 2 getBlock calls (not 4).
  const first=await inspectBootstrap(c as any,job=>job(),{codeCache:cache});
  expect(first.legacyReady).toBe(true);
  expect(blockCalls).toBe(2);
  expect(codeCalls).toBeGreaterThan(20);
  // 2nd rebuild at a later block reuses all cached contract bytecodes -> ZERO getCode calls!
  blockNum+=30n;
  codeCalls=0;blockCalls=0;
  const second=await inspectBootstrap(c as any,job=>job(),{codeCache:cache});
  expect(second.legacyReady).toBe(true);
  expect(blockCalls).toBe(2);
  expect(codeCalls).toBe(0);
  // Uncached disagreement still fails closed and does not poison the cache!
  const freshCache=createCodeCache();
  const bad=await inspectBootstrap([makeClient(false),makeClient(true)] as any,job=>job(),{codeCache:freshCache});
  expect(bad.legacyReady).toBe(false);
  expect(freshCache.size()).toBe(0);
 });

 it('throttles legacy index refreshes inside the 15-min health SLA without skipping incomplete or upgraded states',()=>{
  const now=1_800_000_000_000;
  expect(shouldRefreshLegacyIndex(undefined,1,now)).toBe(true);
  expect(shouldRefreshLegacyIndex({complete:false,providers:1,readAtMs:now-60_000},1,now)).toBe(true);
  expect(shouldRefreshLegacyIndex({complete:true,providers:1,readAtMs:now-60_000},2,now)).toBe(true);
  expect(shouldRefreshLegacyIndex({complete:true,providers:1,readAtMs:now-300_000},1,now)).toBe(false);
  expect(shouldRefreshLegacyIndex({complete:true,providers:1,readAtMs:now-LEGACY_INDEX_REFRESH_MS},1,now)).toBe(true);
  expect(shouldRefreshLegacyIndex({complete:true,providers:1,readAtMs:now+120_000},1,now)).toBe(true);
 });
});
